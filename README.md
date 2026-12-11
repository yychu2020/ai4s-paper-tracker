
# 研图 AI4S · 公开阅读版

跟踪 ICLR、ICML、NeurIPS、AAAI、ACL、CVPR、IJCAI、EMNLP、UAI、AISTATS 和 arXiv，覆盖增强采样、生成式扩散、原子势、反应路径和其他 AI for Chemistry 主题。每日三篇均附原文定位和最小验证。

GitHub Actions 每天在北京时间 07:08 触发采集和 Pages 发布。首日的三篇来自已校读的论文池，后续清单优先使用有原文定位的新增论文。自动整理的阅读卡标记「待校读」。公开期刊快照保存到仓库的 history 目录，供缓存失效时恢复往期清单。

运行 `python build.py --offline` 可用内置题录创建本地静态页面。运行 `python -m http.server 8000 --directory dist` 后可在浏览器查看。去掉 `--offline` 即可同步公开论文源，安装 `pdftotext` 可补充 PDF 阅读位置的提取。

公开版还跟踪更广的 AI for Science 主题。阅读页可直接收藏到站内个人文献库，并查看当天入选论文的证据挂钩 GLM 分析。个人收藏和 PDF 使用当前浏览器的 IndexedDB，支持打开已保存 PDF 与手动导入。能通过跨域请求获取的公开 PDF 在收藏时自动存储。分析使用后台的 ZHIPU_API_KEY Secret 和可选的 ZHIPU_MODEL 仓库变量，最多尝试当天三篇。来源或模型接口暂不可用时仍发布原文阅读卡。

## 公开阅读版的文献库

- 收藏和阅读状态保存在当前浏览器；导入的本地 PDF 存在 IndexedDB。论文详情区分来源上线、arXiv 版本更新和本站收录。
- GitHub Actions 每天北京时间 07:08 检查更新，arXiv 每日采集，会议论文集每三天检查，失败来源下个工作流重试。文献库可以按来源、主题和 CCF 等级每天或每周自动收录题录，在打开网站时补收。
- DOI、arXiv ID 和规范化的英文题名用于合并题录，旧论文链接保留跳转。公开页面维持每日三个独立推荐。
- 今日清单、论文详情和文献库都能预览并导出公众号富文本、纯文本和 HTML。请在微信公众平台编辑器中粘贴复制的稿件。
- Actions 使用既有智谱密钥补齐会议中文题名。页面标注 AI 译名。公开翻译缓存在 translations.json。
- PDF 归档只从可核实再分发授权的原文中收录。版本、作者、许可证、来源和 SHA-256 见 [归档清单](https://github.com/yychu2020/ai4s-paper-tracker/blob/main/pdf-archive.json)；PDF 保存在仓库的 GitHub Releases。每次更新分批处理。
