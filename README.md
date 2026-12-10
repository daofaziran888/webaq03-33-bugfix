# 实验室分析记录

登记送检样品与检测项目，管理试剂标液与质控核查，生成分析报告与归档记录。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 样品登记 | `sample` | 样品登记 | 样品编号、样品名称、采样点位 |
| 检测项目 | `project` | 检测项目 | 样品编号、检测指标、检测标准 |
| 试剂管理 | `reagent` | 试剂管理 | 试剂名称、批号信息、有效期 |
| 仪器登记 | `instrument` | 仪器登记 | 仪器编号、仪器名称、检定日期 |
| 分析记录 | `analysis` | 分析记录 | 样品编号、检测值、方法编号 |
| 标准曲线 | `curve` | 标准曲线 | 曲线编号、相关系数、截距值 |
| 质控样 | `qc` | 质控样 | 质控编号、标称值、实测值 |
| 空白实验 | `blank` | 空白实验 | 空白编号、检测指标、空白值 |
| 平行样 | `parallel` | 平行样 | 样品编号、平行序号、相对偏差 |
| 结果复核 | `review` | 结果复核 | 分析编号、复核结论、复核人 |
| 检测报告 | `report` | 检测报告 | 报告编号、委托单位、签发日期 |
| 温湿度记 | `room` | 温湿度记 | 房间编号、温度读数、湿度读数 |
| 废液记录 | `waste` | 废液记录 | 废液类别、产生量、处置方式 |
| 器皿清洗 | `clean` | 器皿清洗 | 器皿名称、清洗方式、清洗日期 |
| 标准溶液 | `solution` | 标准溶液 | 溶液名称、配制浓度、配制日期 |
| 记录归档 | `archive` | 记录归档 | 档案编号、归档日期、保存年限 |
| 样品追溯 | `trace` | 样品追溯 | 样品编号、流转节点、当前状态 |
| 分析交接 | `handover` | 分析交接 | 交班人员、接班人员、待检样品 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `lab-analysis-desk:entries` 这一项，或调用 `resetModule(模块)`。

## 分析复核依据与撤回后续处理

一份分析（如 `ANA-1`）可以同时挂多条互相独立的异常依据：温湿度记环境异常
（同一房间时间相邻的两条记录也是两条独立依据，可分别确认、分别撤回）与空白实验
超限（如 `BL-2`）。相关实现：

- `src/domain/review-case.ts`：依据台账。依据是否生效只由源记录当前状态/读数实时
  推导；源记录「撤回记录」或被更正回阈值内后，依据标记为「已撤回 · 该项原因不再
  适用」，但受理/办理留痕保留。撤回动作经 `local-service.runAction` 触发
  `noteSourceAction → reconcileAnalysisMarks`，清掉分析行上的残留 `abnormal`；
  只要还有一条生效依据（例如仍超限的 BL-2）未办结，案例保持「待核」且不可放行。
- `src/data/review-ledger-store.ts`：领取/签收/结清/在办接手/放行的责任台账，
  持久化在 `lab-analysis-desk:review-ledger`；同一依据同一时刻只有一个受理人，
  原席可把同一份在办接手继续转到另一条生效依据（`continueHandoff`），也可结清
  环境事项后由下一席领取（`claimBasis`）。
- 页面入口：侧边栏「复核依据台」(`/review-queue`) 与更正明细
  `/review-case/:分析编号`（也兼容 `/review/:分析编号`）；`结果复核` 页顶部的
  「复核依据待办」面板、复核行的「复核明细」、温湿度/空白清单行的「更正明细」
  以及跨模块检查项的「查看复核依据明细」都可进入同一案例。明细页把本次更正的
  源记录固定在页首聚焦卡内，390×844 下撤回按钮位于页首 1120px 以内且可直接执行。
- 链路断言见 `src/domain/review-case.test.ts`，跨模块检查回归见
  `src/domain/cross-module.test.ts`。
