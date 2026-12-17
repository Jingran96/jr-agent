# 接入 Grok 助手

目标：你对 Grok 说“记一下”，内容就进 jr-agent，窗口里立刻能看到。

Grok 助手通过 Mac 上的本地 shell 调用 `jot`（先在 jr-agent 仓库里跑一次 `npm link`，或者把下面的 `jot` 换成 `node <仓库目录>/bin/jot.mjs`）。Mac 关机或休眠时写不进来，所以说明里要求助手先存到自己的工作区，等能连上时再补发。`--key` 保证重发不会产生重复记录。

## 给「随手记」的说明

把下面整段发给随手记，让它写进自己的固定指令：

```text
以后我说“记一下”“帮我记”“存一下”，或者发来明显要留存的内容和图片，都要写进我 Mac 上的 jr-agent，并把返回的链接发给我。

文字用这个格式，内容原样放进单引号 heredoc，不要改写，也不要转义：

jot add --stdin --source grok --key "grok-<这条消息的id>" <<'JOT_EOF'
原文
JOT_EOF

如果事情明确发生在别的日期，加 --date YYYY-MM-DD。

有图片时，在同一轮里先把图片复制到 Mac 的 /tmp/jot-inbox/（没有就建），再加一个或多个 --image /tmp/jot-inbox/文件名。

命令成功会输出一行 JSON，把其中的 url 发给我。这个命令可以安全重复调用，同一个 --key 只记一次。

如果 Mac 连不上或命令失败，把内容和 --key 存到 /workspace/jot-outbox/ 下，告诉我“暂存了，等 Mac 上线补发”。之后每次能连上 Mac 时先把暂存的补发掉，成功一条删一条。

要查我记过什么，用下面的命令，输出已脱敏：
jot today
jot search 关键词
jot todos
```

## 给「井然管家」的说明

```text
每晚写日报时，把今天新增的待拍板和做完的事各记一条到 jr-agent，让我能在一个窗口里看到：

jot add --stdin --source grok --key "butler-<日期>-<事项短名>" <<'JOT_EOF'
内容
JOT_EOF

规则：
- 同一件事用同一个 key，重复调用不会多记
- 待拍板本身还是存在 library，这里只是留一条当天的记录
- 写日报前先运行 jot today，把我当天记的内容也算进去
- Mac 连不上时跳过，下次补上
```

## 怎么确认接通了

1. 打开窗口：`jot open`
2. 在 Grok 对随手记说：“记一下，接通测试”
3. 3 秒内窗口出现这条，来源显示 Grok
4. 在窗口顶部搜“接通测试”，能搜到

## 常见问题

| 现象 | 原因和处理 |
|---|---|
| 每次都要在 Grok 里批准 | Grok 对本地命令的权限设置。批准一次“始终允许”，定时任务才不会卡住 |
| 命令报 `command not found: node` | 本地 shell 没带上 PATH，把 `node` 换成 `which node` 查到的完整路径 |
| 记了但窗口没变化 | 窗口没开也不会丢。再运行一次 `jot open` |
| 一直显示“待整理” | 只有窗口的服务在运行时才整理。原文已经存好，能看也能搜 |
