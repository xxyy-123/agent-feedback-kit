# 参与开发

欢迎用一个具体的失败案例开始。请在 [Issues](https://github.com/xxyy-123/agent-feedback-kit/issues) 搜索相似反馈，附上脱敏后的预期结果、实际结果和复现步骤。涉及敏感信息时请阅读 [安全说明](SECURITY.md)。

## 本地验证

使用 Node.js 20 或更新版本，在仓库根目录运行，无需安装依赖。

```sh
node test.cjs
node tests/properties/check.cjs
node tests/properties/mutations.cjs
node --test tests/regression/review.test.cjs
node tests/regression/demo.cjs
node eval/recurrence.cjs --self-test
node eval/replay.cjs
npm --prefix adapters/dsh test
npm --prefix adapters/antigravity test
node test-guard.cjs --long
node test-guard-hooks.cjs
node demo-guard.cjs
node demo.cjs
node scripts/docs.cjs
```

- 修复缺陷时先加一个能在旧版失败的用例。演示使用合成数据，临时目录在退出时清理。
- 改动退出码、日志格式或检查点字段时，说明旧数据如何处理，同步更新 [使用手册](docs/usage.md) 和 [变更记录](CHANGELOG.md)。
- 声明新平台兼容时，请列出版本和验证步骤。文件复制成功、模拟事件通过、真实会话触发是三种不同的结果。

## 提交前

从 main 新建短分支。查看 git diff 和 git status，排除真实任务记录和用户路径。发起 PR 后检查三个操作系统的 CI 结果。请在描述中说明无法验证的部分，不提交模型密钥或整段会话。

贡献遵循仓库的 [MIT 许可](LICENSE)。
