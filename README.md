# 浏览日报 BrowseDaily

一个 Chrome 扩展（Manifest V3）：在你浏览网页时**本地**记录访问过的页面和轻量交互，每天用**你自己的第三方 AI 接口**生成一份「兴趣摘要」式日报。

- 不截图、不做页面快照、不读取输入框内容、不读取剪贴板内容
- 原始数据只存在本机 IndexedDB；只有点击「生成报告」时才会把**摘要文本**发给你配置的 AI 接口
- 兼容所有 OpenAI 协议接口：OpenAI / DeepSeek / Kimi / 通义 / 本地 Ollama

## 安装（开发者模式）

1. 打开 `chrome://extensions`
2. 右上角打开「开发者模式」
3. 点「加载已解压的扩展程序」，选择本目录
4. 安装完成后会自动打开设置页（也可以点扩展图标 → 设置，或 `chrome://extensions` 里点「扩展程序选项」）

## 配置

| 字段 | 说明 |
| --- | --- |
| Base URL | 填到 `/v1` 为止，例如 `https://api.deepseek.com/v1` |
| 模型名 | 例如 `deepseek-chat`、`gpt-4o-mini`、`moonshot-v1-8k` |
| API Key | 只存本机 `chrome.storage.local`；Ollama 本地可留空 |
| 每天生成时间 | 默认 23:30；电脑没开机下次启动会补生成昨天 |
| 排除站点 | 每行一个域名，默认已含邮箱/支付/网银/政务 |

保存后点「测试连接」确认接口可用。

## 使用

- **日常浏览**：什么都不用做，后台自动记录 URL、标题、正文（截断）、停留时长、点击文字、滚动深度、复制字数
- **看日报**：点扩展图标 → 「打开日报」，或直接访问 `chrome-extension://<扩展ID>/report.html`
- **手动生成**：日报页或弹窗里的「生成报告」
- **导出**：日报页支持复制 / 导出 Markdown

## 数据与隐私

- 数据库：`IndexedDB / browse-daily`，stores：`pages`（按天+URL 唯一）、`events`、`reports`
- 设置：`chrome.storage.local.settings`
- 默认保留 120 天原始记录，报告长期保留；可在设置页调整
- 访问 `chrome://`、扩展商店等页面不会被记录
- 黑名单站点连正文和交互都不记录

## 日报是怎么生成的

1. 按站点分桶（停留时长排序，最多 10 桶，其余合并为「其他」）
2. **Map**：每个桶单独调一次 AI，产出该站点的 gist / topics / highlights
3. **Reduce**：把所有桶摘要合成最终 JSON：总结、主题、时间线、值得回看、明天关注
4. 没配 API Key 时退化为本地统计报告（时间线 + 站点分布），保证日报页永远有内容

这样一天的 token 消耗能压到 1~3 万的量级，而不是把所有正文一次性塞进上下文。

## 开发

```bash
npm test   # manifest 完整性 + 纯逻辑单测 + 全量语法检查
```

目录：

```
manifest.json      MV3 配置
background.js      Service Worker：访问记录、停留计时、定时任务、AI 代理
content.js         正文抽取 + 点击/滚动/复制事件（不读输入）
lib/util.js        纯函数（日期、URL 归一化、黑名单）
lib/store.js       IndexedDB + 设置
lib/ai.js          OpenAI 兼容接口封装
lib/summarize.js   分桶、提示词、本地兜底报告、Markdown 导出
report.html/js     日报页
options.html/js    设置页
popup.html/js      工具栏弹窗
tests/             验证脚本
```

## 已知限制

- 停留时长是「标签页活跃 + 窗口聚焦」的近似值，单段封顶 30 分钟
- 需要登录或强 JS 渲染的页面可能抽不到正文，此时只用标题统计
- SPA 站点的点击可能重复计数，已做 60 条/页上限
- 部分 AI 服务的接口不支持浏览器直连（CORS），可在扩展里改用支持的服务或本地 Ollama
