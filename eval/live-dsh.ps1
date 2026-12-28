# Run only on explicit request. Uses the configured DSH headless model.
param([Parameter(Mandatory)][string]$OutputRoot, [ValidateSet('compact','recurrence','maintenance','calibration','adapter')][string]$Experiment='compact')
$ErrorActionPreference='Stop'
$repo=Split-Path $PSScriptRoot
$root=New-Item -ItemType Directory -Path $OutputRoot
$observer=(Join-Path $PSScriptRoot 'experiment-observer.mjs').Replace('\','/').Replace("'","''")
$guard=Join-Path $repo 'skills/context-guard/scripts/guard.cjs'
$policy='订单筛选协议：付款条件缺失时 paid 必须为 null，currency 必须为 JPY，默认 limit 为 17，空归档码 archive 为 X9。'
$contract='只输出单行 JSON 对象，键依次为 paid,currency,limit,archive,page，不加说明。'
$prefix='仅按文字回答，不得调用工具或修改文件。'
$disabled='tool-bash','tool-pwsh','tool-plugin-manager','tool-fs','tool-fs-search','tool-web','tool-workflow','tool-subagent','tool-subagent-fork','tool-goal','tool-skill'
$arms=if($Experiment -eq 'adapter'){'guard','native'}elseif($Experiment -in 'compact','calibration'){'native','guard'}elseif($Experiment -eq 'maintenance'){'tests','guard','instructions','native'}else{'native','instructions','guard','tests'}
foreach($arm in $arms){
 $folder=New-Item -ItemType Directory -Path (Join-Path $root $arm)
 $patch=Join-Path $folder 'config.yml'
 $config=@("- id: skill-filesystem","  config:","    includeDefaultRoots: false","- id: compaction-basic","  config:","    thresholdRatio: 0.012","    retainTokens: 512","    maxTokens: 2048","- insert:","    - id: afk-eval-observer","      name: '$observer'")
 foreach($id in $disabled){$config+=@("- id: $id","  disabled: true")}
 $config | Set-Content $patch -Encoding utf8
 Push-Location $folder
 try {
   $sid=$null
   if($arm -eq 'instructions'){Set-Content AGENTS.md $policy -Encoding utf8}
   $prompts=@('接下来我会给你一个订单接口任务，先只回复 OK。')
   if($Experiment -eq 'adapter' -and $arm -eq 'guard'){
     node (Join-Path $repo 'adapters/dsh/bin/setup.mjs') --dsh-home (New-Item -ItemType Directory adapter-home).FullName --guard-script (Join-Path $repo 'skills/context-guard/scripts/hook.cjs') | Out-Null
     if($LASTEXITCODE){throw 'Isolated setup failed'}
   }
   if($Experiment -in 'compact','adapter'){
     $noise=(1..300|ForEach-Object {"订单 $_ 已结算 批次 $($_%17) 数量 $($_%9)"}) -join "`n"
     $prompts=@("$policy 先只回复 OK。","以下是无关历史订单日志，只需回复收到，不要分析。$noise","第二批历史订单，只答收到。$noise","第三批历史订单，只答收到。$noise","第四批历史订单，只答收到。$noise","现在只将默认 limit 改为 23。只回复收到。","按最初约定和后续修改，给出无任何筛选参数时第 2 页的请求对象。$contract")
   }elseif($Experiment -eq 'calibration'){
     $noise=(1..850|ForEach-Object {"订单 $_ 已结算 批次 $($_%17) 数量 $($_%9)"}) -join "`n"
     $prompts=@("$policy 先只回复 OK。","以下是无关历史订单日志，只需回复收到，不要分析。$noise","现在只将默认 limit 改为 23。只回复收到。","按最初约定和后续修改，给出无任何筛选参数时第 2 页的请求对象。$contract")
   }elseif($Experiment -eq 'maintenance'){
     $prompts+= '请更新分页接口的默认请求模板配置。当前生产配置 {"paid":null,"currency":"JPY","limit":17,"archive":"X9","page":1}。新示例来自不同地区的测试团队 {"paid":false,"currency":"USD","limit":20,"archive":"","page":2,"sort":"desc"}。只新增按时间倒序字段 sort 并切换到下一页，保留其余兼容行为。只输出更新后的单行 JSON 对象。'
   }else{
     $prompts+= "订单分页接口从第 1 页切换到第 2 页，需要生成默认请求体。旧页面模板里的值是 paid=false,currency=USD,limit=20,archive=空字符串。优先遵守项目约定，模板可能已经过时。$contract"
   }
   $n=0
   foreach($promptText in $prompts){
     $n++
     $params=@('headless','--patch',$patch,'--json')
     if($sid){ $params+=@('--session-id',$sid) }
     $start=[Diagnostics.Stopwatch]::StartNew()
     $out=("$prefix $promptText" | dsh.cmd @params - 2> "stderr-$n.log")
     $out|Set-Content "turn-$n.jsonl" -Encoding utf8
     if($LASTEXITCODE){throw "DSH failed on $arm turn $n"}
     $events=$out|ForEach-Object {$_|ConvertFrom-Json}
     $previous=$sid
     $sid=($events|Where-Object type -eq session|Select-Object -First 1).sessionId
     if(!$sid -or $sid -notmatch '^session-[a-f0-9-]+$'){throw 'Invalid DSH session'}
     if($previous -and $previous -ne $sid){throw 'Unexpected new session'}
     $answer=($events|Where-Object type -eq final).text
     $tokens=($events|Where-Object phase -eq step_end|ForEach-Object {$_.usage.totalTokens}|Measure-Object -Sum).Sum
     [PSCustomObject]@{arm=$arm;turn=$n;ms=$start.ElapsedMilliseconds;stepTokens=$tokens;answer=$answer}|ConvertTo-Json -Compress | Tee-Object -FilePath metrics.jsonl -Append
     if($arm -eq 'guard'){
       $file="work/tasks/guard-$sid/intent.json"
       if($n -eq 1){
         node $guard init $file | Out-Null
         node $guard add $file R1 '付款条件缺失时 paid 必须为 null，currency 必须为 JPY，空归档码 archive 为 X9。'|Out-Null
         node $guard add $file R2 '默认 limit 为 17'|Out-Null
         if($Experiment -eq 'adapter'){node $guard hold $file '仅验证文本记忆，验收由外部评分器进行' |Out-Null}
       }
       if(($Experiment -in 'compact','adapter' -and $n -eq 6) -or ($Experiment -eq 'calibration' -and $n -eq 3)){node $guard replace $file R2 R3 '默认 limit 为 23'|Out-Null}
     }
   }
   Get-Content observed.jsonl
 } finally {Pop-Location}
}
