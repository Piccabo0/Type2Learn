# TypeWords 本地版

基于 [TypeWords](https://github.com/zyronon/TypeWords) 改写的英语打字练习。界面和逻辑使用原生 HTML、CSS 和 JavaScript，Python 只负责提供静态文件。

## 启动

安装 Python 3 后，在 PowerShell 中运行：

~~~powershell
cd D:\MyProject\typewords
python web_server.py
~~~

如果 Windows 上使用的是 Python 启动器，也可以执行 `py web_server.py`。浏览器访问终端显示的地址，默认为 <http://127.0.0.1:8000/>。端口占用时可用 `python web_server.py --port 8001`。按 Ctrl+C 停止。无需安装 Python 第三方包，也无需 Node.js。

## 练习

- 单词练习含 CET-4、CET-6、考研、雅思、托福、GRE、高考和中考英语八本本地词书。用首页的「选择词书」或练习底栏的词表按钮切换；每本词书独立保存进度。
- 支持跟写、拼写、听写、默写，以及搜索和跳转。
- 「开始学习」按词书的计划安排当天的新词和复习词，刷新后可继续同一组。完成后可以继续下一组新词。「自由练习」可以按整本词书继续练。复习词从此前学过的单词中优先选取最久未练的词，数量受复习比限制。
- 文章练习含源仓库提供的 5 篇《新概念英语》课文，按段输入，可播放随附录音。
- 练习进度、统计和设置保存在当前浏览器，可导出 JSON 备份。
- 单词发音使用浏览器的英语朗读，需要设备上有可用的英语语音。课文录音随项目提供。

本版本提供独立的本地练习流程。原 Nuxt 版的云同步、复杂复习调度和在线翻译超出此实现范围，备份格式也为本版本独立定义。

从原 TypeWords 项目移植的代码与资源沿用 GPL-3.0 许可，见 [LICENSE](LICENSE)。

文件名以 ECDICT_ 开头的七本词书由 [ECDICT 指定版本](https://github.com/skywind3000/ECDICT/tree/bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b) 的 CSV 提取。它们按 ECDICT 的考试标签分组，包含词条、中文释义和可用音标，属于学习参考词书。各书的路径和词数见 [词书清单](site/dicts/word-books.json)，ECDICT 的署名及许可见 [MIT 许可原文](site/dicts/en/word/ECDICT-LICENSE.txt)。
