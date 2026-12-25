# WinkNovel

WinkNovel 是一个面向中文长篇小说的本地创作工作台。你可以从构思和大纲开始，分卷管理正文、人物、世界设定和伏笔，也可以把规划、写作、审查、润色编排成可复用的工作流。AI 功能连接你自行配置的 OpenAI 兼容服务。

## 创作工作台

- **原创与续写**。在书架管理项目，按卷和章节组织内容，编辑正文并导出。
- **长篇资料管理**。维护人物、世界设定、关系与伏笔，按章节查阅状态和历史记录。
- **工作流编排**。从内置模板开始，把提示词、模型节点和审查步骤连接起来。
- **提示词与润色**。管理自定义提示词，按项目或章节调整写作要求。
- **本机备份**。按类别导出工作区数据，或在另一台机器导入备份。

![使用演示数据的小说创作工作台](imgs/chapter-workbench.png)

## 工作流

选择内置模板，或在画布上添加、连接节点。可以在编辑器里设置节点输入、提示词和模型，再从章节工作台运行绑定的流程。

![工作流模板选择与画布预览](imgs/workflow-templates.png)

## 从源码运行

需要 Python 3.10 或更高版本，以及 Node.js 22.12 和 npm 10.9 或更高版本。下面的命令从仓库根目录开始执行。

### macOS 和 Linux

```bash
cd wink_novel
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
bash start_backend.sh
```

### Windows PowerShell

```powershell
cd wink_novel
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
.\.venv\Scripts\python.exe launch.py
```

macOS 和 Linux 的启动脚本会在首次启动时安装前端依赖并构建。看到服务启动成功后，打开 [http://localhost:8000](http://localhost:8000)。Windows 使用 `launch.py` 时会自动打开浏览器。

开发前端时，从 `wink_novel/` 分别运行 `python -m uvicorn backend.main:app --reload --port 8000` 和 `npm --prefix frontend run dev`，然后打开 [http://localhost:5173](http://localhost:5173)。

## 配置 AI

1. 打开顶部的 **AI 配置**。
2. 填写服务商提供的 OpenAI 兼容 **API 地址**、**API Key**、**模型名称**，点击 **添加模型**。地址示例为 `https://api.example.com/v1`。
3. 在已添加模型列表中点击 **测试**，确认服务可以返回回复。
4. 在 **全局 Agent 配置** 中选择刚添加的模型，点击 **保存配置**。

![添加和测试自定义模型的 AI 配置页面](imgs/ai-config.png)

## 数据存放

小说、章节、大纲和工作流运行记录默认写入 `wink_novel/work_space/`。自定义模型、API Key 与生成设置保存在本机的 `wink_novel/config/`，用户提示词保存在 `wink_novel/user_prompt/`。调用模型时，当前任务使用的提示词和小说上下文会发送到你配置的服务。使用 **数据备份** 时，可以自行决定是否将 AI 密钥包含在加密备份中。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| `wink_novel/frontend/` | React 与 Vite 前端 |
| `wink_novel/backend/` | FastAPI、小说工作区与工作流 |
| `wink_novel/core/` | 自定义模型配置与 AI 请求 |
| `agent_prompt/` | 随项目分发的 Agent 提示词 |

欢迎提交问题或 PR。报告问题时，可以附上复现步骤、运行环境和已经脱敏的截图。

## 许可证

项目源码采用 [MIT 许可证](LICENSE)。第三方资源沿用各自的许可，插图来源见 [资源说明](wink_novel/frontend/src/assets/writing-tip-doodles/SOURCES.md)。
