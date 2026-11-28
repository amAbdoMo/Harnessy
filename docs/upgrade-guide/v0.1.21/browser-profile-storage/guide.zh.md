---
kind: upgrade-guide
description: "只支持版本 2 及更早网站配置元数据的 Desktop 无法打开包含个人浏览器配置的文件。"
---

# 浏览器配置元数据版本 3

[English](guide.md) | 中文

## 变更

Desktop 可以读取已有的版本 1 和 2 记录，保留配置 ID、存储分区和 MCP 连接。保存个人浏览器配置会将 `website-profiles.json` 写为版本 3。只支持版本 2 及更早元数据的 Desktop 无法打开该文件。

## 迁移

1. 使用现有数据目录启动新版 Desktop。打开**保存的网站配置**，确认列表中仍显示已有配置。
2. 如需使用个人配置，请在新建配置时选择**无 MCP 服务器**。请使用能读取版本 3 的 Desktop 版本访问此数据目录。
