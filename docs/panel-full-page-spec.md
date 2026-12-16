# 面板整页编辑模式规格（草案）

- 状态：已实现（2026-12-06）；待提交。
- 2026-12-10：移除 Providers 顶部的全局 **Fetch all models**；保留每个 provider 的 **Fetch models** 和 Route 目标里的 **Fetch all models from all providers**。
- 起草：2026-12-06，worktree `panel-fullpage`（分支 `feat/panel-fullpage`，基于 `diag/fetch-observability` / `b543559`）。
- 范围：只改 `src/panel.tsx` 的面板呈现与页面状态；不改 worker、协议、配置结构、路由与调度行为。

## 1. 问题和目标

Orca 右侧栏很窄。现在所有「展开一大块」的编辑/选择界面都塞在卡片或列表行下面，带来三个直接问题：

1. **纵向空间被同级内容挤占**：表单展开后，上面的卡片和下面的列表还在，长表单只能靠整个面板滚动。
2. **嵌套滚动**：模型列表用 `Box maxHeight={240|280} scroll="y"` 包住，几百条模型要在一个小窗口里滚，搜索和勾选都很别扭。
3. **同类界面结构不一致**：有的用 `AddSection`，有的在 ProviderCard 内联编辑，有的是独立选择器盒子；同样是「编辑/选择」，阅读和操作方式各不相同。

目标：把所有「展开一大块」的编辑/选择界面统一收成**一种整页模式**，共用同一套外壳；页面内只做一件事。

## 2. 已定边界（来自上一轮讨论）

- 整页化的 7 个入口：五种表单（Provider 的 Add/Edit 两个入口、Route、Policy、Client key、VPN）+ 两个模型选择器（单 provider、Route 目标）。全局 Provider 模型搜索已于 2026-12-10 移除。
- 五个表单和三个选择器共用一套整页外壳；表单形态带「保存/取消」，选择器形态带搜索 + 「Done」。
- Add provider 和 Edit provider 是两个入口，v1 不合并实现，只共用整页外壳与现有字段分组。（2026-12-06 已确认）
- Route 目标选择器是子页：Route 表单 → 整页选目标 → 回到 Route 表单；表单状态在 atom 里，来回不丢。
- 保持内联：Edit key、各处开关类小控件、删除确认的 `Callout`。
- 不动：其它标签页的列表和只读展示。
- 一块完整工作一次提交。

## 3. 界面清单与现状

证据均来自 `src/panel.tsx`（HEAD `b543559`）。

| # | 界面 | 现有实现 | 现状问题 | 目标形态 |
|---|---|---|---|---|
| 1 | Add provider | `Providers()` + `AddSection`（约 5466 行） | 内联大块；preset/custom/webchat 三种模式挤在同一卡片 | 整页表单 |
| 2 | Edit provider | `ProviderCard()` 的 `editing` 分支（约 4200 行）+ `startEditProvider()` | 在 Provider 卡片内部展开；和 Key 列表、用量信息争空间 | 整页表单 |
| 3 | Route | `RoutesPane()` + `AddSection`（约 6288 行） | 内联；目标列表 `maxHeight={240}` | 整页表单 |
| 4 | Policy | `PoliciesCard()` + `AddSection`（约 5780 行） | 内联；Match/Rewrites/Failover 很长 | 整页表单 |
| 5 | Client key | `ClientAccess()` + `AddSection`（约 6828 行） | 内联；字段少但和外层卡片重复 | 整页表单 |
| 6 | VPN server | `VpnServersCard()` 内联表单（约 4849 行） | 内联；和服务器列表争空间 | 整页表单 |
| 7 | ModelPicker | 单个 provider 的模型勾选（约 2693 行） | `maxHeight={240}` 嵌套滚动 | 整页选择器 |
| 8 | GlobalModelPicker | Providers 顶部「Search all providers」 | — | **已移除（2026-12-10）** |
| 9 | RouteTargetPicker | Route 表单里的目标搜索（约 6044 行） | 嵌在表单里，再套一层滚动 | 整页选择器（Route 子页） |
| — | Edit key | `keyEditFor`（约 4580 行） | 行内展开，内容短 | **保持内联** |
| — | 开关、删除确认 | `Switch`、`ConfirmDelete` | 短控件 | **保持内联** |

## 4. 共享整页外壳

### 4.1 结构

新增一个共享组件 `FullPage`（名称暂定），所有 9 个界面都用它渲染：

```text
┌─────────────────────────────┐
│ ← Back   页面标题   [主操作] │  ← 顶部固定：返回 + 标题 + 主操作
│ 一行说明 / 一行提示（可选）    │
├─────────────────────────────┤
│                             │
│ 页面正文（独立滚动）          │  ← 一次只做一件事
│                             │
└─────────────────────────────┘
```

- 顶部栏固定；正文在它下面单独滚动。实现是 `Box height="100%"` 的纵向布局 + `Box grow minHeight={0} scroll="y"` 的正文区，不依赖 CSS sticky。
- 顶栏里预留一个固定高度的状态位；成功/错误提示只替换这一行的内容，出现和消失都不改变正文起点，不把正文往下推。
- `← Back` 就是取消：关闭当前页，丢弃未保存的改动，回到来源页；不再有底部 `Cancel`。
- 表单页主操作沿用现有文案（`Add provider` / `Save route` / `Add policy` / `Create key` / `Add VPN server` 等），不统一改写成 `Save`。
- 选择器页主操作沿用现有动词（`Use N models` / `Apply changes` / `Make N available` / `Done`），不为了统一而丢掉信息。
- 主操作放顶部右侧；次要操作（如 `Remove usage source`）排在主操作左边。
- components panel **收不到页面宽度**：宿主只给 guest 发 `render` / `event` / `visibility` / `hydrate` 等消息，没有 `width` / `resize`；guest 本身是隐藏的。因此不能按宽度在「图标+文字」和「图标」之间切换。固定用紧凑形态：左边 `← Back` 用短文字，右边操作一律 `IconButton` + `tooltip`，最多两个；需要更多操作时放到页面正文的次要按钮里。

### 4.2 页面范围

- 打开整页时**隐藏标签导航**（`Navigation`），只保留整页本身。
- 整页时 `StatusBanner` 的大块 `Done` / 错误区域由页面顶栏的一行提示替代；否则会出现「StatusBanner + 页面顶栏」两条固定栏。列表页的 `StatusBanner` 不变。（Q9）
- 标签页内容区被整页替换；关闭后回到来源标签页的列表。
- Overview 的「Add a provider」先切到 Providers，再打开整页；返回时回 Providers，不回到 Overview。

### 4.3 页面状态

- 沿用现有 atom 作为唯一数据源，不新造一份表单状态：
  - `addProviderOpen` / `providerEditFor`
  - `routeOpen` / `routeEditName` / `routeTargets`，新增 `routeTargetsOpen`
  - `policyOpen` / `policyEditIndex`
  - `clientKeyOpen`
  - `vpnFormOpen` / `vpnEditId`
  - `modelPickerFor` / `globalModelsOpen`
- 由现有 atom **派生**当前页面，不新增总路由 atom：

```text
model picker
  > global model picker
  > route target picker（routeTargetsOpen）
  > route form
  > provider edit
  > add provider
  > policy form
  > client key form
  > VPN form
  > 普通标签页
```

- 关闭页面只重置该页现有的 atom（沿用今天的 reset 函数），不碰配置和别的页面。
- 页面状态不持久化：刷新/重开面板回到列表，和现在一致。

### 4.4 滚动

- 去掉模型/目标列表的 `maxHeight` 嵌套滚动，正文只保留页面级的一个滚动区。
- 顶部栏固定：整页用 `Box height="100%" direction="column"`，顶栏 `shrink={false}`，正文 `Box grow minHeight={0} scroll="y"`；滚动只发生在正文区。
- 已核实：Orca 的 components panel 根容器是 `h-full min-h-0 flex flex-col overflow-y-auto p-3`（`PluginDeclarativeView`），`Box height="100%"` 可以拿到确定高度；根容器不会滚动，滚动由正文区承担。（2026-12-06 更新）

### 4.5 Orca 现有能力盘点与复用

先查了本机 Orca 1.4.287 的组件目录（`orca-components*.d.ts`）、渲染实现和 host API，结论如下。

**没有可复用的「页面 / 弹窗」原语。** 组件目录没有 Dialog、Modal、Sheet、Overlay、Page；host API 也没有打开新面板或导航到插件内页面的方法。`FullPage` 必须自建，不能假装 Orca 有原生整页容器。

**能不能在插件页面用弹窗？不能（按当前 Orca 1.4.287 的公开能力）：**

- components panel 的组件目录没有 Dialog / Modal / Sheet / Overlay；也没有 portal、z-index 或「盖住整个应用」的 API。
- host API 里唯一的原生对话框是 `files.saveAs`（保存文件），不是通用弹窗；`notifications.show` 只是通知，不能承载表单；`shell.openExternal` 是打开外部浏览器。
- 理论上可以把面板改成 HTML panel，用自定义 HTML/CSS 在面板内画一个「遮罩层」，但它仍然只覆盖侧栏面板，不是应用级弹窗；同时会丢掉 Orca components 和现有全部 UI 结构，不划算。
- `window.confirm/alert/prompt` 不是 Orca 插件 API，样式不受控、在沙箱里行为不可靠，不采用。
- 结论：确认类交互继续用内联 `Callout`（现有 `ConfirmDelete` 的做法）；「大块编辑/选择」只能用面板内整页切换。

**「自己造一个弹窗」的可行性：**

- **components panel 内：造不出真正的浮层。** 组件只能是 Orca 目录里的标签，不能写 `div`、`className`、`style`，也没有 `position: fixed/absolute`、z-index 或 portal；未知组件/属性会被丢弃。最多把整页内容换成一个「看起来像弹窗」的居中卡片，但它仍在正常文档流里，不会盖住任何东西，本质就是整页切换的一种外观。
- **改成 HTML panel：能画面板内遮罩，但不是应用级弹窗。** HTML panel 可以有任意 CSS，`position: fixed` 的遮罩也只能覆盖侧栏 iframe；同时会丢掉 Orca components、主题 token、现有测试和全部 UI 结构，代价远大于收益。
- **用 `editor.open` 开主编辑区标签页：能拿到更大面积，但不是弹窗。** 这是 worker 侧 API（desktop only），需要在插件里贡献自定义 editor、写临时文件、再和 panel 同步状态；它打开的是主编辑区的一个 tab，不是浮层。属于另一套架构，不在本次范围。
- **结论：不造弹窗。** 如果只是想要「弹窗的样子」，可以给 `FullPage` 加一个居中卡片的外观变体；如果是要更大空间，整页切换已经足够。

**可以复用的组件：**

| 组件 | 能力 | 结论 |
|---|---|---|
| `Table` | 多选、虚拟滚动（只画可见行）、键盘操作、排序、`hasMore`、`maxHeight: sm/md/lg/none`（实测 CSS 上限约 256/384/512px）、窄栏自动隐藏列 | **评估后不采用**；收益只在超长列表，代价是重新引入内部滚动、丢掉分组和批量按钮 |
| `Field` | label + description + error + required 的字段外壳 | 可选；当前 `Input` 自带 label，v1 不强行替换 |
| `Toolbar` | 一组控件，方向键在控件间移动 | 可选；底部操作栏用 `Row` 已经够，v1 不引入 |
| `Tabs` | 只画选中 Tab 的 children | 可选；Add provider 的三种模式可以换成 Tabs，但会改测试和交互，v1 保留现有按钮 |
| `Collapsible` | 可折叠分组 | 可选；Policy 的 Match/Rewrites/Failover 可以折叠，但属于额外交互，v1 不做 |
| `EmptyState` / `Spinner` / `Progress` | 空态、加载、进度 | 可选润色；不改变结构，可最后按需加 |
| `KeyValue` | 只读键值摘要 | 已在 PolicyCard 使用；Route 表单摘要也可复用 |

**不适合复用的组件：**

- `List` / `ListItem`：交互行只能整行 press，不能在里面放 Checkbox/按钮；不适合多选模型列表。
- `Tree`：只有单选 `selected`，没有多选；不适合模型/目标选择。
- `Card`：只有标题和描述，没有返回/底部操作，不能当整页外壳。

**为什么不用 `Table`（2026-12-06 已确认）：**

- 真正的收益只有虚拟滚动：一次渲染上限是 5000 节点，一个 `Checkbox` 行大约 1 个节点；1000 条模型加外层容器仍在预算内，典型 provider 目录是几百条，远没到必须虚拟化的程度。
- 代价却正好打在目标上：`Table` 自带约 512px 的内部滚动，重新引入「列表套滚动」；provider 分组要变成 Provider 列；没有分组标题、没有 `new` 徽标位、没有「Select shown / Select all」批量按钮，这些都要在表格外另做。
- 现有 Checkbox 列表已经支持分组、批量、`new` 标记和 ordered 模式的上下移动；为了虚拟化重写一套表格逻辑，diff 和测试都更大，收益不成立。
- 结论：保留自建的 Checkbox 列表，去掉 `maxHeight`，让整页跟随面板滚动。只有以后真实目录稳定超过约 1500–2000 条、渲染出现明显卡顿，再单独评估虚拟化。

### 4.6 其它 Orca 插件的交互参考（2026-12-06）

抽查了社区里 UI 较复杂的几个插件（本地 clone 后读源码）：

> 使用量说明：Orca 目录不提供安装量/下载量，只能看 GitHub stars。抽样时的数据：DueGin/ensemble 91★/14 fork（社区目录第一，750 个插件里最高），beads-orca 36★，enhance-prompt 11★，bot-inbox 6★，git-overview 3★；全目录中位数 0★、p90 5★。生态还很年轻，这些样本只能说明「常见做法」，不能证明「用户很多」。

| 插件 | 面板类型 | 值得借鉴的交互 |
|---|---|---|
| `DueGin/orca-ensemble` | HTML panel | 编辑 preset 时整个面板被编辑器替换：`if (editingPreset) return <PresetEditor .../>`，左上角箭头返回 Teams；大编辑（Team editor / Run report）放进 **custom editor tab**（`.team.json` / `.team-run.json` 链接文件 + `editor.open`），在 editor 里用真正的 modal |
| `Roflochinsky/beads-orca` | HTML panel | 列表点开 issue 是右侧 drawer（`position: fixed`，`role="dialog"`）；窄屏断点下 drawer 变成 `width: 100vw` 全屏；新建/确认用原生 `<dialog>`；表格头 sticky |
| `ablause/orca-bot-inbox` | HTML panel | 列表 + 内联展开的 detail；segmented 过滤、键盘选择、操作后短暂 undo；短内容不跳页 |
| `gino8080/orca-git-overview` | HTML panel | changes / branches / graph 三个 tab；diff 用 custom editor tab（`.gitdiff`）打开，不塞进侧栏 |
| `cattfan/orca-enhance-prompt` | HTML panel | React + Radix Dialog 做确认/说明；设置按 section 分组；一屏一个主操作 |

**从这些插件得到的结论：**

1. **没有一个组件面板插件在造应用级弹窗。** 有 modal 的例子全是 HTML panel 或 custom editor；它们能用 `<dialog>` / Radix，是因为有完整 DOM 和 CSS。
2. **窄栏里的「大编辑」惯例就是整页替换。** DueGin 的 preset editor、Beads 窄屏 drawer 都是「进入一个全屏视图，左上角返回」，和我们的 `FullPage` 一致。
3. **再大就换 surface。** 需要真正宽的表单、真正的 modal 时，这些插件的做法是 custom editor tab（`editor.open` + 链接文件），不是把侧栏撑大。这是以后可选的升级路线，不是本次范围。
4. **短内容保持内联。** ablause 的 detail、Beads 的 quick actions 都说明：一行能说清的操作不要跳页；对应我们的 Edit key / 开关 / 删除确认。

**可借用的细节：**

- 页头用「← 返回 + 位置/标题」的 breadcrumb 感（DueGin 的 `te-crumb`），不必做大标题。
- 一个主操作放显眼位置，次要操作用 ghost/菜单，避免底部按钮堆一排（DueGin 的 toolbar）。
- 窄屏断点下 drawer → 全屏（Beads），我们的面板本来就是窄屏，所以直接落到整页。
- 短列表用内联展开，长列表才进整页（ablause）。

**不适用、不要硬搬：**

- sticky 头/尾：components panel 没有 sticky，HTML 插件才有。
- toast / undo banner：Orca components 没有 toast，只有内联 `Callout` 和 `StatusBanner`。
- 原生 `<dialog>` / Radix：需要 HTML panel，和当前 components 架构不兼容。

## 5. 逐页规格

### 5.1 Add provider（#1）

- 标题：`Add provider`。
- 顶部保留三选一：`From preset` / `Custom provider` / `Web chat`。
- 正文：
  - Preset：Preset Select、名称、Keys。
  - Custom：名称、Endpoints、Models、Usage source、Keys。
  - Web chat：现有 `WebChat` 多步流程整体放进整页。
- 顶部右侧：Preset/Custom 的主操作是 `Add provider`；Web chat 没有额外主操作（流程自己的按钮不动）。`Back` 即取消。Web chat 的 `Back` 会取消进行中的登录：停止轮询、调用 `webchatCancel`、清掉 `webchatLogins` / `webchatPasteFor` / `webchatReconnectFor`，再关闭整页。（2026-12-06 已确认）
- 成功后关闭整页，回到 Providers 列表。

### 5.2 Edit provider（#2）

- 标题：`Edit provider · <displayName>`。
- 正文：Display name、Endpoints、Models、Usage source。
- Models 的 `Fetch models` 打开模型选择器子页（#7），返回后仍是 Edit provider，字段不丢。
- 顶部右侧：`Save changes`；`Back` 即取消。
- Usage source 保留自己的 `Save usage source` / `Remove usage source`（它不是主表单的一部分，单独提交）。
- 成功后关闭整页，回到 Providers 列表；失败留在页面，错误显示在 StatusBanner。

### 5.3 Route（#3）

- 标题：`New route` / `Edit route · <name>`。
- 正文：Model alias；Targets 摘要 + `Choose targets`；目标警告；Retries per target；VPN / proxy。
- 目标不再内联展开；`Choose targets` 打开 #9。
- 顶部右侧：`Add route` / `Save route`；`Back` 即取消。
- 成功后关闭整页；失败留在页面。

### 5.4 Route targets（#9）

- 标题：`Targets · <route name>`；未命名新路由显示 `Targets`。
- 正文：搜索、批量选择、按 provider/model 的勾选列表、`Fetch all models from all providers`、`Try sequence`、ordered 模式下的上下移动。
- 选择**立即写入** `routeTargets` atom；`Done` 只关闭子页，返回 Route 表单，不保存路由。（2026-12-06 已确认）
- 顶部右侧：`Done`；左上 `← Back` 等价。
- 从 Route 表单返回后，Model alias / Retries / VPN / 已选目标全部保留。

### 5.5 Policy（#4）

- 标题：`New policy` / `Edit policy · <name>`。
- 正文：Match、Default model、Rewrites、Failover。
- Policy fallback 选择器**保持内联**（不在 9 项清单里），并**去掉 `maxHeight={240}`**，跟随 Policy 整页一起滚动。（2026-12-06 已确认）
- 顶部右侧：`Add policy` / `Save policy`；`Back` 即取消。
- 成功后关闭整页，回到 Settings。

### 5.6 Client key（#5）

- 标题：`New client key`。
- 正文：Key name、Expires at、Limits JSON。
- 顶部右侧：`Create key`；`Back` 即取消。
- 成功后关闭整页，回到 Settings；一次性 key 的 `Callout` 仍显示在 Client access 卡片里。

### 5.7 VPN server（#6）

- 标题：`New VPN server` / `Edit VPN server · <name>`。
- 正文：Server name、Protocol、Host/Port、Credentials。
- 顶部右侧：`Add VPN server` / `Save VPN server`；`Back` 即取消。
- 成功后关闭整页，回到 Settings；失败留在页面。

### 5.8 ModelPicker（#7）

- 标题：`Models · <provider>` 或 `Models · custom provider`。
- 正文：搜索、批量选择、数量统计、完整勾选列表（无 `maxHeight`）。
- 选择是草稿；`Back` 丢弃，顶部右侧主操作写回来源（custom Models 文本框 / Edit provider Models 文本框 / provider 配置）。
- 来源由 token 决定：`custom` / `edit:<provider>` / `provider:<provider>`；关闭后回到对应页面。

### 5.9 GlobalModelPicker（#8，已移除）

Providers 顶部的全局模型搜索已移除。批量发现只保留在 Route 目标编辑器里；每个 provider 的模型仍通过该 provider 卡片上的 **Fetch models** 管理。

## 6. 保持内联的界面

- **Edit key**：现有 `keyEditFor` 行内展开；包含 Copy、Edit key、Remove key、Name、Priority、Weight、Limits。它是单条 Key 的短操作，不占整页。
- **Add key**：Provider 卡片里的多行 Key 草稿继续保持内联（不在 9 项清单里）。
- **开关**：Provider enabled、Policy enabled、Key enabled、优化开关等继续用 `Switch`。
- **删除确认**：`ConfirmDelete` 继续在触发位置用 `Callout`，不做整页，也不引入弹窗。

## 7. 跨页面行为

### 7.1 返回

- 顶部 `← Back` 就是取消：关闭当前页，丢弃本页未保存的改动。
- Route targets 的 `Done`/`Back` 只退回 Route 表单，不丢表单状态。
- 没有多级历史：页面最多一层父页（Route targets → Route form）。

### 7.2 未保存改动

- v1 **不弹确认，直接丢弃**，和今天的 `Cancel` 一致；Orca 没有 dialog 原语，做确认会多一层内联状态。（2026-12-06 已确认）
- 如果担心长 Policy 的 Rewrites 丢失，可后续单独加「有改动时 Back 先显示内联确认」，不放进本次范围。

### 7.3 错误与成功

- 保存失败：页面保持打开，顶部栏下方显示错误；错误保持到下一次操作或页面关闭。
- 保存成功：页面关闭，列表页的 `StatusBanner` 显示成功信息；整页内也可以用一行自动消失的提示（见 Q9）。
- 请求进行中：沿用现有的 `saving` / `fetching` 禁用状态；本次不新增全局 loading。
- components panel 没有 Toast / Overlay 组件，`notifications.show` 是桌面通知而不是页面内 toast；所以「toast」只能做成**内联提示**：
  - 成功提示在顶部栏下方显示一行，约 4 秒后自动消失；列表页的 `Done` `Callout` 也可以用同样的自动消失逻辑。
  - 错误提示不自动消失，保持到下一次操作或页面关闭，避免用户错过原因。
  - 不做悬浮、遮罩、右下角 toast；那需要 HTML panel 或 custom editor。
- Orca 的 `notifications.show` 是系统桌面通知，不是页面内提示；本次**不采用**。
- 最终方案：**固定顶栏里预留一行状态位**，提示只替换内容、不改变布局。成功用 success tone 显示约 4 秒后清空；错误用 danger tone 常驻到下一次操作或页面关闭。列表页的 `StatusBanner` 成功 `Callout` 也采用同样的 4 秒自动消失；错误不自动消失。
- components panel 不能做真正的浮层（没有 `position`、z-index、负 margin），所以不能「盖在正文上」；预留状态位是唯一不推正文的实现。

### 7.4 标签页与刷新

- 打开整页时隐藏标签导航；关闭后回到来源标签页。
- 页面状态不持久化；面板重开/刷新回到列表。

### 7.5 Web chat 退出

- 在 Add provider 的 Web chat 模式里，整页 `Back` 等价于取消：停止自动抓取轮询、对进行中的 transport 调用 `webchatCancel`、清空粘贴/重连等临时状态，然后关闭整页。
- 不保留后台登录：避免用户看不到的 Chrome 窗口和「过一会 provider 突然出现」。想继续就重新进入 Web chat 重新登录。

## 8. 非目标

- 不新增 Orca 弹窗、Sheet、Modal、第二面板或独立窗口。
- 不改 worker、`protocol.ts`、配置 schema、路由/调度逻辑。
- 不改 Overview / Usage / Logs / Agents 的列表与只读展示。
- 不重做 Key 的复制/编辑/删除流程。
- 不做表单草稿持久化、跨页面恢复、并发编辑冲突处理。
- 不自行实现模型列表虚拟化、分页或新搜索后端；如果采用 Orca 的 `Table`，虚拟滚动是组件自带的。
- 不统一 Add provider 与 Edit provider 的业务实现（是否合并见待定项）。

## 9. 技术约束与证据

- **没有 dialog 原语**：Orca 组件目录（`orca-components*.d.ts`，本机 Orca 1.4.287）没有 Dialog/Modal/Sheet/Overlay；现有代码也注明 “Orca has no dialog primitive”（`ConfirmDelete` 注释）。所以「整页」只能是面板内视图切换。
- **面板状态在 atom**：components panel 没有 DOM/hook；页面切换靠 atom 派生，现有表单状态本来就在 atom 里，适合直接复用。
- **相对导入可用**：Orca 插件文档允许 panel 导入 `orca`、`orca/*` 和相对文件；但本次为了少动结构，优先留在 `src/panel.tsx`，不拆新文件。
- **渲染上限**：单次渲染 5000 节点、depth 64、512 KiB 数据。去掉 `maxHeight` 不会增加节点数，但几百条模型本来就接近上限；搜索/过滤仍是主要手段，本次不新增虚拟化。
- **组件能力**：`Box` 支持 `scroll` / `maxHeight`，但没有 sticky；`Tabs` 不能当页面栈用。components panel 的根容器是 `h-full min-h-0 overflow-y-auto`，提供确定高度；整页用 `Box height="100%"` + 正文 `Box grow minHeight={0} scroll="y"` 实现固定顶栏。
- **测试基线**：`orca plugin test .` 在当前分支有 1 个已知基线失败 `webchat-auth.test.mjs:166 desktopEnv`（macOS 上 `XDG_RUNTIME_DIR` 不存在）；改动验收时以「除该基线外全绿」为准。

## 10. 验证计划

### 10.1 自动化

- `orca plugin test .`：面板渲染 + 交互测试（现有测试需要按整页流程调整）。
- `npm test`：sidecar/scheduler 等非 UI 测试，确认没有意外影响。
- `npm run validate`、`orca plugin check .`：manifest、组件 props、渲染检查。

### 10.2 需要新增/调整的测试

- 打开每个整页后，标签导航消失、页面标题/返回存在。
- `Back` 返回来源列表，列表内容不变。
- Route 表单 ↔ Route targets：进入、勾选、`Done`、回表单，alias/retries/VPN/目标都保留。
- ModelPicker 从 custom / edit provider / provider 卡片三处打开，关闭后回到正确位置。
- 保存失败时页面不关闭且错误可见；保存成功后页面关闭。
- Policy 页没有 `maxHeight` 嵌套滚动（用树结构断言不存在该节点）。
- 现有 Add provider / Edit provider / Route / Policy / VPN / 模型搜索测试按新流程更新。

### 10.3 手工验收

- 窄栏下五个表单从头到尾只需一次滚动。
- 几百条模型的选择器可搜索、可批量勾选，不再出现内层小滚动框。
- 返回/取消不会丢别的页面状态，也不会误保存。

## 11. 待定问题（需要确认）

以下按影响面排序。未确认前不动代码。

| # | 问题 | 我的建议 | 影响 |
|---|---|---|---|
| ~~Q1~~ | ~~「整页」是否隐藏 `StatusBanner`（插件标题、网关启停、状态/错误）？~~ **已更新：隐藏标签导航；列表页保留 StatusBanner，整页用顶栏内联提示替代大块 Done/错误（Q9）。** | — | — |
| ~~Q2~~ | ~~Add provider 和 Edit provider 是否合并成同一个表单实现？~~ **已定：v1 不合并，只共用整页外壳与现有字段分组。** | — | — |
| ~~Q3~~ | ~~Policy 的 fallback 选择器是否也整页化？~~ **已定：不整页化，保持内联并去掉 `maxHeight`，跟随整页滚动。** | — | — |
| ~~Q4~~ | ~~未保存改动是否需要确认？~~ **已定：v1 不确认，Back/Cancel 直接丢弃。** | — | — |
| ~~Q5~~ | ~~Web chat 登录进行中按 Back/Cancel 怎么处理？~~ **已定：退出即取消，停止轮询、调用 `webchatCancel`、清理临时状态。** | — | — |
| ~~Q6~~ | ~~Route targets 的 `Done` 是否顺带保存 Route？~~ **已定：不保存，只回表单；保存仍由 `Save route` 负责。** | — | — |
| ~~Q7~~ | ~~整页正文依赖面板根滚动，还是固定高度自滚动？~~ **已更新：固定顶栏 + 正文独立滚动；用 `Box height="100%"` 的纵向布局，不用 CSS sticky。** | — | — |
| ~~Q8~~ | ~~三个选择器是否改用 Orca 原生 `Table` 多选？~~ **已定：不采用，保留自建 Checkbox 列表并去掉 `maxHeight`。** | — | — |
| ~~Q9~~ | ~~操作后的 `Done` 能否用 toast / Orca 通知？~~ **已定：都不用；用固定顶栏下方的一行内联状态，成功 4 秒自动消失、错误常驻。** | — | — |
| ~~Q10~~ | ~~顶栏能否按页面宽度切换「图标+文字 / 图标」？~~ **已定：components panel 拿不到宽度，不能切换；固定用 `← Back` + 右侧 `IconButton` + tooltip。** | — | — |

## 12. 实施切分

按「一块完整工作一次提交」执行，但内部按以下顺序落地，避免大爆炸：

1. 加 `FullPage` 外壳 + `routeTargetsOpen` + 页面派生/隐藏导航；先迁移一个最简单的 Client key，验证结构和测试。
2. 迁移 Provider add/edit + ModelPicker；处理 token 返回关系。
3. 迁移 Route + Route targets；补表单 ↔ 子页状态保留测试。
4. 迁移 Policy + VPN；去掉相关 `maxHeight`。
5. 迁移 GlobalModelPicker；清理 `AddSection` 死代码。
6. 全量测试、`orca plugin check`、手工窄栏验收，一次提交。

## 13. 验收清单

- [x] 7 个界面都以同一个 `FullPage` 外壳呈现，没有第二套页面容器。
- [x] 5 个表单都只有顶部 `← Back` + 顶部右侧主操作；3 个选择器都有搜索 + 顶部右侧完成。
- [x] Route → targets → Route 来回不丢状态。
- [x] Edit key、开关、删除确认仍内联。
- [x] 其它标签页的列表和只读展示未改。
- [x] 没有新增 dialog/modal/窗口依赖。
- [x] `npm test`、`orca plugin test .`（除已知基线）、`npm run validate`、`orca plugin check .` 通过。

## 14. 实现记录（2026-12-06）

- `src/panel.tsx`
  - 新增 `FullPage`：固定顶栏（`← Back` + 标题 + 右侧 `IconButton`）、预留状态行、正文 `Box grow minHeight={0} scroll="y"`。
  - 新增 `pageOpen()`：整页时隐藏 `StatusBanner` 与 `Navigation`，由 `Section()` 直接渲染页面。
  - 新增 `routeTargetsOpen`，Route 表单与目标选择器成为「表单 ↔ 子页」。
  - 新增 `flash()`：成功消息 4 秒后自动清空；错误保持。
  - 拆出 `AddProviderPage`、`ProviderEditPage`、`ModelPickerPage`、`GlobalModelPickerPage`、`RouteFormPage`、`RouteTargetsPage`、`PolicyPage`、`ClientKeyPage`、`VpnFormPage`；移除内联 `AddSection` 与 ProviderCard 编辑块。
  - Policy fallback 与 Route target 列表去掉 `maxHeight`。
- `tests/panel.test.tsx`
  - 现有流程按「整页 + 顶部 icon action + Route 子页」更新。
  - 新增：整页隐藏导航/Back 返回、Route 表单往返状态、保存失败留页显示错误、Provider 编辑 → 模型选择器 → 返回。
- 验证：`orca plugin test .` 349 个测试，除已知 `webchat-auth desktopEnv` 基线外全绿；`npm test` 311 pass + 同一基线；`npm run validate`、`orca plugin check .` 通过。
- 2026-12-10 补充：移除了 Providers 顶部的全局 `Fetch all models` 入口及其 `GlobalModelPickerPage` / `fetchAllModels` / `saveGlobalModels` 代码；Route 目标里的全局 fetch 保留。
