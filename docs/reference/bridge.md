# 本机委派桥接

桌面后端就绪后独立启动 HTTP 桥接，不依赖 Desktop Web 开关。固定监听 `127.0.0.1`；`PIMOON_BRIDGE_PORT` 可设为 `0..65535`，默认 `0` 自动分配端口。设置该环境变量后需重新启动桌面应用。

连接信息保存在 `PIMOON_HOME/bridge/token.json`：`token` 是 32 字节随机值的十六进制表示，`port` 是实际端口。令牌在重启后保留，端口可能变化。客户端每次重连重新读取此文件；应用停止时连接应直接失败，不在客户端自动排队派单。

所有请求需带 `Authorization: Bearer <token>`。拒绝任何 Origin 头，Host 仅接受 `127.0.0.1:<port>` 或 `[::1]:<port>`。JSON 请求最大 1 MiB。不要把令牌写进日志、提示词、仓库或模型工具参数。同一操作系统用户的其他进程仍可读取令牌；它不是针对本机恶意程序的安全隔离。

## 路由对照

第二阶段客户端完成切换前保留旧接口。下表中的旧 `/bridge` 前缀均可换成 `/bridge/v2`，但 `messages`、`review` 在 v2 合并为 `POST /bridge/v2/tasks/:id/send`。v2 列表及详情默认精简，`?view=full` 返回完整记录和每轮报告。

`send` 接受 `{text?, verdict?, expectedDeliveryId?, model?, thinking?}`。裁决必须指定当前交付 ID；过期返回 409。`accepted` 关闭任务；再带 `text` 则原子归档本轮并在原会话开启下一轮。`rejected` 必须带非空意见并开启下一轮。只传 `text` 是插话，不撤销已交付报告；一轮不可重复交付。验收须等待会话空闲。旧 `review` 的 `feedback` 仍是裁决意见，不解释为通过后续跑。

派单和开启下一轮均可分别指定 `thinking`（`low`、`medium`、`high`）和 `model`；省略项不覆盖，普通插话不能换档。交付时固化实际模型与思考档位，历史保留本轮值及显式指定的下一轮值。派单可传 `model`，推荐 `provider/id`，也接受唯一的裸 ID。不填按原有项目/默认规则选择，开工后固定在任务上；不会写回项目或用户偏好。两种路由均支持 `send`；只有开启下一轮的裁决可带 `model`，旧 `review` 打回也可换模型。未知、歧义或缺少凭据均在入队或归档前返回 400。精简快照的 `model` 是当前 `provider/id`（尚未选定为 `null`）；历史的 `model` 属于已交付轮，显式换模另记 `nextModel`。

## 过渡期接口

| 请求 | 参数 / 返回 |
| --- | --- |
| `POST /bridge/tasks` | `{cwd, goal, acceptance: string[], constraints: string[], title?, kind?, docs?: string[], model?: string, thinking?: string}`；201 返回 `{id,state}` |
| `GET /bridge/models` | 已配置凭据的可选模型：`[{id: "provider/id", name}]` |
| `GET /bridge/tasks` | 任务快照数组 |
| `GET /bridge/tasks/:id` | 单个任务快照 |
| `GET /bridge/events?after=0&wait=25` | `{epoch, seq, tasks: string[]}`；tasks 仅含变化的 ID |
| `POST /bridge/tasks/:id/dialogs/:dialogId` | `{value, feedback?, answers?}`，value 为字符串或 null；成功 204，已结束 409 |
| `POST /bridge/tasks/:id/messages` | `{text}`；普通文本，运行时插话、空闲时续跑；成功 204 |
| `POST /bridge/tasks/:id/review` | `{verdict, feedback?, model?, thinking?}`，verdict 为 `accepted` 或 `rejected`；打回必须有意见；成功 204 |
| `POST /bridge/tasks/:id/cancel` | 无请求体；成功 204 |

事件游标仅在当前 epoch 有意义。epoch 变化后重新列出全部任务；即使没有事件，任务查询才是状态依据。长轮询最多等待 25 秒，断开连接会释放等待。

任务快照包含 brief、Git 基线、当前状态、挂起弹窗、交付、验收意见、打回历史及最后执行错误。stalled 附最后一条助手消息的前 2000 字及 `lastMessageId`（当前分支最后一条消息标识）；客户端可据此区分回复文字相同的不同停滞回合。secret/editor 弹窗不返回编辑正文，只能由用户应答。

同一 Git 根目录（非 Git 使用真实目录）的 shared 单按持久 FIFO 入场，等待期间为 queued，可取消。stalled 和 delivered 仍占用该名额；取消、验收通过或会话丢失后释放。同仓库的人工修改不会被阻止。

派单等待本地目录、Git 基线和记录持久化，不等待模型完成；异常慢的磁盘或 Git 预检仍可能增加派单延迟。启动与模型错误记入任务。队列入场前持久化会话头，入场时采集基线；重启只推进未入场队列，不重放已入场请求。tasks.json 从旧数组迁移为 `{version:2,tasks}`。

在委派客户端最近 60 秒内查询任务或轮询事件时，委派会话的审批与完成通知不再推给桌面；普通会话不受影响。用户仍可在桌面打开同一会话应答或停止任务。

## 当前交付边界

委派会话在 CodeAct 中提供 `ask(question, options?)` 和 `deliver(summary, changes, verification, unverified, objections)`。后五项报告内容除 summary 为字符串，其余均为字符串数组。ask 复用桌面输入/选择弹窗；取消返回 `{answered: false, answer: null}`。答案仅用于澄清需求，不授予操作权限。deliver 持久化报告并由宿主记录当前 HEAD、轮次和不可变 ID。`commits`（最多 50 行、每行 256 字符）及 `diffstat`（4096 字符）只比较本轮基线与交付提交，不含未提交变更；`truncated` 标记截断，无法比较或采集失败时 `evidenceAvailable=false`，仍保存报告；会话空闲后才进入 delivered。普通回复结束但未调用 deliver 仍为 stalled。

`kind` 缺省 implement，另支持 review、research。`docs` 仅列出材料，宿主不自动读取文件或执行项目配置。

工具按任务记录中的会话 ID 装配，执行资源回收、重新打开与宿主重启后仍可恢复；普通会话不注册这些工具或委派提示。打回后沿用同一会话继续执行。交付记录只能由宿主写入，没有对外提交交付报告的 HTTP 接口。

本机桥接不负责外部客户端的对话、通知和训练数据隔离；客户端应把事件视为外部 agent 数据，自己验证交付 diff 和测试，不把报告当作通过证明。

任务记录原子写入 `bridge/tasks.json`。`bridge/host.lock` 阻止同一配置目录启动多个写入宿主；只自动清理已退出进程留下的锁，不覆盖活跃宿主。不要手动编辑运行中任务文件。
