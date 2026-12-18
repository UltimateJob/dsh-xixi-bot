# 维护者发布指南

日常推送只跑测试。正式版由维护者手动触发，GitHub Release、DSH 索引和 npm 使用同一个提交和同一份已验收的安装包。修改功能后需要重新打包和验收。

## 一次性授权

在 npm 的 `dsh-xixi-bot` 包设置中打开 **Trusted Publisher**，选择 **GitHub Actions**。在 GitHub 仓库的 **Environments** 里为 `npm` 配置部署保护，限定正式版本标签，可设置人工审批。建议在 npm 确认以下信息后再启用发布。

| 设置项 | 值 |
| --- | --- |
| GitHub 用户 | `UltimateJob` |
| 仓库 | `dsh-xixi-bot` |
| 工作流文件名 | `publish.yml` |
| Environment | `npm` |
| 授权操作 | 启用 `npm publish`，无需管理 dist-tags 的额外权限 |

授权保存在 npm 包的设置中。工作流运行时通过 OIDC 获取短期凭据，仓库和 GitHub Secrets 都无需配置写入令牌。只有发布任务有申请凭据的权限。请保护工作流文件和版本标签，限制可以修改它们的账号。[npm 可信发布说明](https://docs.npmjs.com/trusted-publishers/)

## 版本冻结后

1. 核对 `package.json` 和两种语言 README 中的版本。单独推送版本提交到 main，等该提交上的 Tests 全部通过，再更新索引。若多个提交一起推送，GitHub 可能只为最后一个提交运行测试。
2. 在该提交上执行[发行包验收](validation.md#发行包验收)，保存生成的 tgz、index.json 和 SHA256SUMS。记录本地验证过的 tgz 的 SHA-256。测试完成后不要重新打包。
3. 给已通过测试的提交打上与包版本一致的 `vX.Y.Z` 标签。创建正式 GitHub Release，上传这三个文件。草稿和预发布不能进入正式发布流程。
4. 在 **Actions → npm release → Run workflow** 选择该版本标签。默认只做离线演练。正式发布时勾选 Publish，填入本地 tgz 的 64 位小写 SHA-256。工作流先核对版本、Tests 记录、Release 状态和 GitHub 记录的摘要，再下载并独立校验安装包。
5. 核对 npm 返回的版本及安装包摘要。将本次生成的 index.json 单独提交到 main，使 DSH 订阅者获得同一版本。若网络中断，先确认 npm 是否已收到该版本，再决定是否重试。不要移动已发布的版本标签。
