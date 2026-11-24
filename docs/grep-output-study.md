# grep 输出契约研究（非产品接口）

运行 `python scripts/benchmark/grep-output-study.py`。固定三个模块、15 个字面量任务，同一 Git 工作树，关闭 textconv、颜色，单线程；逐文件按 LF 切行的字节包含关系作为独立参考。第一轮预热，后六轮轮换顺序；时间包含启动 Git，不是 pimoon 或模型的耗时。仅覆盖被 Git 跟踪的 UTF-8 TS 源码；不验证权限、取消、regex 或扫描降级。

`docs/benchmarks/grep-output-study.json` 保存原始样本。`pimoon_projection` 是额外通过实际 CodeAct grep 采集的，不是 Python 脚本生成的。复现时对每行调用 `grep(path=[scope],glob="*.ts",mode="literal",query=query)`；把所有 region.path 去重，与参考路径集合判等；再对展示行中含 query 的 (path,line) 去重、按 path 计数，与参考计数映射判等。零命中也必须精确。两个指标仅衡量能否直接从导航投影恢复完整统计，不衡量导航质量。

同引擎输出对照：lines/counts/files 合计 177126/7129/6763 字节。counts 与 files 的大小接近，前者可推导清单，反之不可。完整行结果也能推导计数，但不是所有任务都需要承担传输成本。当前 pimoon 导航投影直接恢复完整路径为 10/15，恢复逐文件行数为 4/15。不要因此评价定位能力，也不要据 Git 读热文件实验推断 pimoon 加速。

源码 `text-scanner.ts` 中每个成功文件已有 totalHits，汇总后只保留全局 totalHits 和有上限的明细。候选应在该层保存逐文件计数，而非从切片、AST 或展示行倒推。完整性需要区分范围预算、显式路径错误、跳过文件和输出展示限制。下一步先对 >10000 行、同一行多次出现、部分失败和导航任务盲测，再决定是否改变工具描述。

外部参考：[SWE-agent 搜索接口消融](https://arxiv.org/html/2405.15793v3)、[Loc-Bench](https://huggingface.co/datasets/czlll/Loc-Bench_V1)、[BFCL 多轮评估](https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html)。此次未跑外部榜单或模型 A/B。
