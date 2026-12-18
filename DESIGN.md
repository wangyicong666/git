# 文案生产 Agent — 设计方案

> 目标：输入商品 → 产出可发 **小红书 / 抖音** 的标题 + 正文（非详情页卖点文案）。  
> 对外名称：**文案生产**；目录可仍为 `ecommerce-content`

---

## 1. 目标与约束

### 1.1 你要的能力

| 能力 | 说明 |
| --- | --- |
| 按商品生产文案 | 输入商品信息后，按流水线产出营销内容 |
| 三方向选择 | 每个生产节点一次生成 **3 个不同方向**，你选 1 个 |
| 确认门闸 | **未确认不得进入下一步** |
| 可观测 | 每个节点记录 **token 消耗** 与 **生产耗时** |
| 节点回滚 | 任意已完成节点可回滚；回滚后其后节点作废 |
| 跨会话记忆 | 关闭 Web 再打开，商品输入与选择进度仍在 |

### 1.2 本方案锁定的默认（未再追问时的拍板）

1. **生产流水线（5 个生产节点 + 首尾）**  
   `intake → title → selling_points → detail_copy → short_script → export`
2. **承载方式**  
   **专用工作流 Web 页 + Agent SDK 后端（HTTP channel）**  
   - Web 负责步骤 UI、三选一、确认/回滚、耗时与 token 展示  
   - Agent 负责生成与业务工具  
   - 状态存在服务端（按 `projectId`），浏览器只存 `projectId` 以便恢复

---

## 2. 整体架构

```mermaid
flowchart LR
  subgraph web [WorkflowWeb]
    UI[StepUI]
    LS[localStorage_projectId]
  end
  subgraph api [AgentSDK_HTTP]
    Ch[workflow_channel]
    Tools[server_tools]
    Store[ProjectStore]
  end
  subgraph model [Model]
    Gen[ContentGenerator]
  end
  UI -->|REST_actions| Ch
  Ch --> Tools
  Tools --> Store
  Tools --> Gen
  LS -.->|resume| UI
  Store -->|snapshot| UI
```

### 2.1 职责划分

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| Web UI | 步骤渲染、选方向、确认/回滚按钮、展示 token/耗时、列表恢复项目 | 直接调模型、自造文案规则 |
| Channel / Tools | 状态机推进、门闸、回滚、计量写入、持久化 | 自由发挥改节点顺序 |
| Model + Skill | 在给定节点生成 3 个方向文案 | 跳过确认、私自写库 |

原则（对齐 Agent SDK 预算）：

- **代码拥有**：确认门闸、回滚、去重写库、计量落库  
- **模型拥有**：文案内容、三个方向的差异化表达  

---

## 3. 生产流水线（节点定义）

```mermaid
stateDiagram-v2
  [*] --> intake
  intake --> title: brief_ready
  title --> selling_points: confirmed
  selling_points --> detail_copy: confirmed
  detail_copy --> short_script: confirmed
  short_script --> export: confirmed
  export --> [*]

  title --> title: regenerate
  selling_points --> selling_points: regenerate
  detail_copy --> detail_copy: regenerate
  short_script --> short_script: regenerate
```

| 节点 ID | 名称 | 输入 | 输出（每节点 3 方向） | 确认后锁定 |
| --- | --- | --- | --- | --- |
| `intake` | 商品简报 | 用户填写 | 规范化 `ProductBrief` | `brief` |
| `title` | 营销标题 | brief | 3 组标题方向 | `selectedTitle` |
| `selling_points` | 卖点 | brief + title | 3 组卖点清单 | `selectedSellingPoints` |
| `detail_copy` | 详情文案 | 上文已确认内容 | 3 篇详情方向 | `selectedDetailCopy` |
| `short_script` | 短视频/社媒脚本 | 上文已确认内容 | 3 条脚本方向 | `selectedShortScript` |
| `export` | 成稿导出 | 全部已确认 | 最终 `ContentPackage` | `package` |

### 3.1 「三个方向」约定

每个生产节点（除 `intake` / `export`）生成恰好 3 个候选，强制差异轴例如：

1. **理性功效向**（参数、对比、可信）  
2. **情绪场景向**（人群、使用瞬间、共鸣）  
3. **促销转化向**（利益点、紧迫感、行动号召）  

候选结构统一：

```ts
type DirectionCandidate = {
  id: string;           // 如 "title_v2"
  axis: "rational" | "emotional" | "conversion";
  label: string;        // 短标签，给 UI 展示
  content: string;      // 正文
  rationale: string;    // 一句话说明为何这个方向
};
```

### 3.2 确认门闸

- 节点状态：`idle → generating → awaiting_choice → confirmed | rolled_back`
- 仅当 `awaiting_choice` 且用户选中 `candidateId` 后，才允许 `confirm`
- `confirm` 成功后：写入 `lockedResult`，`currentNode` 前进到下一节点
- **禁止**：未 confirm 时调用下一节点的 generate

---

## 4. 状态机与回滚

### 4.1 项目状态（核心）

```ts
type NodeId =
  | "intake"
  | "title"
  | "selling_points"
  | "detail_copy"
  | "short_script"
  | "export";

type NodeRun = {
  nodeId: NodeId;
  status: "idle" | "generating" | "awaiting_choice" | "confirmed" | "voided";
  candidates: DirectionCandidate[];      // 最多 3
  selectedCandidateId?: string;
  lockedResult?: unknown;                // 确认后的定稿
  metrics?: StepMetrics;                 // 最近一次生成计量
  history: NodeRunSnapshot[];            // 同节点多次生成的快照，便于回滚/重看
};

type Project = {
  projectId: string;
  createdAt: string;
  updatedAt: string;
  title: string;                         // 来自商品名
  brief?: ProductBrief;
  currentNode: NodeId;
  nodes: Record<NodeId, NodeRun>;
  totals: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    durationMs: number;
  };
  eventLog: ProjectEvent[];              // 审计：生成/确认/回滚
};
```

### 4.2 回滚规则

用户对节点 `N` 执行 `rollback`：

1. 将 `N` 及 **之后所有节点** 标为 `voided`（或重置为 `idle`，清空 candidates / lockedResult）  
2. `currentNode = N`  
3. 保留 `N` 之前节点的 `confirmed` 结果不变  
4. 写入 `eventLog`：`{ type: "rollback", toNode: N, at }`  
5. **不删除**历史 `history` 快照（可只读回看），但业务上以最新有效链为准  

```mermaid
flowchart TD
  A[User_rollback_to_title] --> B[void_selling_points]
  B --> C[void_detail_copy]
  C --> D[void_short_script]
  D --> E[void_export]
  E --> F[currentNode_equals_title]
  F --> G[await_regenerate_or_rechoose]
```

「每个节点都能回滚」= 任意已进入过的节点都可指定为回滚目标；`intake` 回滚等于重建简报（可选二次确认）。

---

## 5. Token 消耗与生产时间监控

### 5.1 逐步计量

每次 `generate`（含同节点重新生成）：

```ts
type StepMetrics = {
  nodeId: NodeId;
  runId: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  modelId: string;
};
```

- **耗时**：工具层在调用模型前后打点（`Date.now()`），不信任模型自报  
- **Token**：从 Agent / 模型响应的 usage 字段读取；若通道暂无 usage，记 `null` 并在 UI 显示「未计量」，不得伪造数字  
- 成功后：  
  - 写入该节点 `metrics`  
  - 累加到 `project.totals`  
  - 追加 `eventLog`：`generate`

### 5.2 UI 展示

每个节点卡片展示：

- 本次：`durationMs`、`input/output/total tokens`  
- 项目合计：顶栏 `totals`  
- 事件时间线：生成 / 选择 / 确认 / 回滚

---

## 6. 记忆与跨 Web 会话恢复

### 6.1 为什么不能只靠聊天上下文

关掉 Web 后，浏览器内存与单次 playground 对话都会丢。必须有 **服务端项目快照** + **客户端 projectId**。

### 6.2 持久化设计

| 存储 | 内容 | 寿命 |
| --- | --- | --- |
| 服务端 `ProjectStore`（Agent `host.kv` + `host.files`） | 完整 `Project` JSON | 跨进程、跨打开 |
| 浏览器 `localStorage` | `lastProjectId`、最近项目列表（id + 标题 + updatedAt） | 本机浏览器 |
| 可选：导出文件 | 用户下载的成稿包 | 用户侧 |

键设计：

- `project:{projectId}` → 完整项目 JSON  
- `user:projects` 或按匿名设备：`device:{deviceId}:index` → 项目索引列表  

打开 Web 时：

1. 读 `localStorage.lastProjectId`  
2. 调用 `GET /projects/:id`（或 channel 工具 `load_project`）  
3. 还原步骤条、已确认内容、当前待选的 3 方向  

新建：`create_project` → 返回 `projectId` → 写入 localStorage。

### 6.3 与 Agent SDK 的对应

- 可变业务状态：**`ctx.host.kv`**（项目元数据、索引）  
- 大快照/成稿：**`ctx.host.files`**（如 `projects/{id}.json`）  
- 禁止依赖进程内 `Map` 作为唯一记忆（托管重启会丢）

---

## 7. API / Tool 表面（实现时再编码）

均为 **server tools**，带门闸；模型不直接改确认态。

| Tool | effect | 作用 |
| --- | --- | --- |
| `create_project` | write | 建项目，返回 `projectId` |
| `load_project` | read | 按 id 取快照 |
| `list_projects` | read | 最近项目 |
| `save_product_brief` | write | intake 写入并规范化 brief |
| `generate_directions` | idempotent | 对 `currentNode` 生成 3 方向；写 metrics |
| `select_direction` | write | 只记录选择，不前进 |
| `confirm_node` | write | 校验已选择 → 锁定 → 前进 |
| `rollback_to_node` | write | 回滚到指定节点 |
| `export_package` | write | 汇总已确认内容为成稿 |
| `get_metrics` | read | 节点/合计计量 |

HTTP channel 把上述能力映射为 REST，供 Web 调用，例如：

- `POST /v1/channels/workflow/projects`  
- `GET  /v1/channels/workflow/projects/:id`  
- `POST /v1/channels/workflow/projects/:id/generate`  
- `POST /v1/channels/workflow/projects/:id/select`  
- `POST /v1/channels/workflow/projects/:id/confirm`  
- `POST /v1/channels/workflow/projects/:id/rollback`  

Channel 对写操作返回 `202` 后异步也可，但本工作流更适合 **同步返回最新 Project 快照**，降低 UI 复杂度。

---

## 8. 模型与 Skill

### 8.1 模型（沿用先前默认）

- `grok-4.7`  
- `reasoning_effort=high`  
- `fast=true`

### 8.2 Skill：`ecommerce-copy`

规定：

- 各节点输出 JSON schema（3 candidates）  
- 差异轴强制（rational / emotional / conversion）  
- 禁用绝对化医疗/功效承诺等合规提示  
- 必须吃「已确认上游」上下文，禁止推翻已锁定文案事实  

### 8.3 `instructions.md` 要点

- 你是电商营销内容流水线助手  
- 只通过工具改项目状态  
- 用户未 confirm 时，不得声称已进入下一节点  
- 回复中附带本步 metrics 摘要（与工具落库一致）

---

## 9. Web 交互草图（单页工作流）

```
┌─────────────────────────────────────────────┐
│ 项目：xxx咖啡豆    合计 Token: 12.4k  耗时: 48s │
│ [最近项目 ▾]  [导出]                           │
├──────────┬──────────────────────────────────┤
│ ✓ 简报   │ 当前：营销标题                      │
│ ● 标题   │                                    │
│ ○ 卖点   │  ┌方向1┐ ┌方向2┐ ┌方向3┐           │
│ ○ 详情   │  │理性 │ │情绪 │ │转化 │           │
│ ○ 脚本   │  └─────┘ └─────┘ └─────┘           │
│ ○ 导出   │  本次: 820 tokens / 6.2s            │
│          │  [重新生成] [确认并下一步]           │
│          │  [回滚到上一节点]                    │
└──────────┴──────────────────────────────────┘
```

交互要点：

- 左侧步骤可点 **已确认或当前** 节点触发回滚（需二次确认对话框）  
- 三卡片单选；未选中时「确认」禁用  
- 关闭浏览器后再开：自动 `load_project(lastProjectId)`

---

## 10. 建议目录（将来实现时）

```
ecommerce-content/
├── DESIGN.md                 ← 本文件
├── package.json
├── bot/
│   ├── agent.ts
│   ├── instructions.md
│   ├── tools/
│   │   ├── create_project.ts
│   │   ├── load_project.ts
│   │   ├── list_projects.ts
│   │   ├── save_product_brief.ts
│   │   ├── generate_directions.ts
│   │   ├── select_direction.ts
│   │   ├── confirm_node.ts
│   │   ├── rollback_to_node.ts
│   │   ├── export_package.ts
│   │   └── get_metrics.ts
│   ├── lib/
│   │   ├── project-store.ts    # kv/files 读写
│   │   ├── state-machine.ts    # 门闸与回滚
│   │   └── metrics.ts
│   ├── skills/
│   │   └── ecommerce-copy.md
│   └── channels/
│       └── workflow.ts         # HTTP 工作流 API
├── web/                        # 专用工作流前端（可选同仓）
│   └── ...
└── evals/
    ├── evals.config.ts
    └── smoke.eval.ts           # create→generate→select→confirm 冒烟
```

首期文件数可能超过极简 demo；若要砍范围，可合并 tools 为 `project_action` 单工具 + 内部分发，但 **状态机仍必须在代码侧**。

---

## 11. 验收标准（方案级）

1. 输入商品后，标题节点出现 **恰好 3** 个方向。  
2. 未确认时，卖点节点不可生成。  
3. 确认标题后进入卖点；回滚到标题后，卖点/详情/脚本均失效。  
4. 每次生成都能看到该步耗时；有 usage 时显示 token，并累加合计。  
5. 关闭 Web，仅用原 `projectId` 打开，能看到商品简报与已确认选择。  

---

## 12. 明确不做（本设计边界）

- 不在本阶段写/跑 Agent SDK 脚手架代码  
- 不做自动发布到电商平台  
- 不做多用户账号体系（首期用 `projectId` + 本机 localStorage）  
- 不保证无 usage 字段的模型通道能显示真实 token（届时 UI 标「未计量」）

---

## 13. 下一步（你确认「开始实现」之后）

1. 安装 Node 并 `agent-sdk init ./ecommerce-content`  
2. 落 `lib/state-machine` + `project-store` + 门闸 tools  
3. 加 `workflow` HTTP channel  
4. 做最小 Web 页：步骤条 + 三选一 + 恢复  
5. smoke eval：门闸与回滚路径  
|
