# pi-schedule-wakeup

让 Pi 在指定时间后回到当前会话，自动继续一轮对话。适合后台构建、测试等不需要一直等待的任务。

例如，告诉 Pi：

> 3 分钟后检查后台构建日志。如果构建失败，告诉我第一条错误。

## 安装

从 npm 安装：

```sh
pi install npm:@oldflag2333333/pi-schedule-wakeup
```

也可以从 GitHub 安装（需要仓库读取权限）：

```sh
pi install git:github.com/oldflag2333333/pi-schedule-wakeup
```

本地开发可在仓库根目录执行 `pi install "$PWD"`。只保留一种安装方式。如果之前使用单文件版，请先移走 `~/.pi/agent/extensions/schedule-wakeup.ts`，避免重复注册。在已打开的 Pi 会话里执行 `/reload` 生效。

## 使用

| 命令 | 功能 |
| --- | --- |
| `/wakeups` | 按触发时间列出当前会话的预约 |
| `/wakeups cancel w1` | 取消指定预约 |
| `/wakeups clear` | 取消全部预约 |

Pi 可以调用两个工具：

- `schedule_wakeup({ delay, message })`：预约一次唤醒，返回编号。延迟范围为 1 秒到 24 小时，支持 `30s`、`1.5m`、`2m30s`、`1h` 或纯秒数 `120`。
- `cancel_wakeup({ id })`：取消指定预约，省略 `id` 则取消全部。

到期后，消息以 follow-up 方式加入会话，不打断正在执行的任务。每次唤醒只触发一次，可能产生新的模型调用费用。计时器仅保存在内存里，切换会话、重新加载插件或退出 Pi 会清空预约；它不能唤醒休眠的电脑或重启 Pi。

## 开发

使用 Node.js 24，在仓库根目录执行：

```sh
npm ci
npm run check
```
