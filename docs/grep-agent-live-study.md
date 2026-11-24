# Sol 6.2：grep 输出契约的真实模型探索

三个独立夹具任务（共用同一合成工作区模板）：32 个日志的逐文件行数、免运费实现定位、两路径中一个缺失的部分计数。严格校验 answer.json、输入内容。A 为原有工具；B 是 grep 可选 counts；C 仅把 B 的参数说明改为只在穷举/计行时选用，定位实现时省略。三组均为 pimoon CodeAct 文件工具、无进程函数、无 GUI、订阅 SSE，low/medium 各跑每种任务一次，共 18 个独立会话。未更改桌面配置。首个基线启动失败于本地模型目录没有注册 pimoon 原生补充 provider，发生在发请求前；修正基准装配后按实际请求模型/effort 核验，未替换模型。

复跑：在隔离父环境下运行 `node scripts/bench-live-tools.mjs --live --apps=pimoon --model=gpt-6.2-sol --thinking=low --source-home=<授权的源配置目录> --scenario-module=./benchmark/grep-agent-scenarios.mjs --scenarios=tally,locate,partial`；B 加 `--grep-counts`，C 再加 `--grep-intent`；medium 替换 thinking。需有效授权，不自动刷新。每个会话新工作区，模型可自行选择文件工具；研究插件只在构建测试 bundle 时装入。原始会话、manifest 留在忽略目录，仓库仅保留脱敏记录。

A/B/C 每组六题均通过，均 20 个模型请求；provider totalTokens（含缓存）分别为 55082/57235/58031。所有真实响应有 usage；不能把总 tokens 换算为订阅费用。穷举题两档基线各 read 32 次，而 B/C 均使用一次 grep；不是说 32 次 read 等于 32 轮模型请求。B 的两次定位都以 counts 搜关键词，只命中展示文案；C 的两次定位均未选 counts。C-low 定位中生成了无效的空 find 查询，仍多花一轮。面对缺失文件有些正确流程仍有预期的工具错误。无证据显示最终准确率提高。只验证三个题目，每格一次，C 是查看 B 后探索性追加，缓存/网络/调度未受控，勿当独立验证或稳定速度结论。

下一轮优先测试真正困难的多目录穷举和有干扰项的跨文件定位；用未参与改说明的题目、预先冻结说明，交错多次采样。分别比较精确答案、模型请求和额外 I/O，不用调用指定工具作为过关条件。先不接入产品。
