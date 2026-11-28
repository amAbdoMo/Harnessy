---
kind: upgrade-guide
description: "Desktop versions that read website profile metadata through version 2 cannot open files containing personal browser profiles."
---

# Browser profile metadata version 3

English | [中文](guide.zh.md)

## Change

Desktop reads existing version 1 and 2 records and retains their profile IDs, storage partitions and MCP connections. Saving a personal browser profile writes version 3 of `website-profiles.json`. Desktop versions that support metadata through version 2 cannot open that file.

## Migration

1. Start the updated Desktop with its existing data directory. Open **Saved website profiles** and verify that the existing profiles are listed.
2. To use personal profiles, create a new profile with **No MCP server**. Keep this data directory with a Desktop build that can read version 3.
