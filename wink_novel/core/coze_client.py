"""
Coze API客户端 - 支持会话ID管理和流式响应
"""

import requests
import json
import time
import os
from typing import Dict, Any, Optional, Callable

from core.llm_user_errors import empty_llm_response_message

class CozeClient:
    """Coze API客户端 - 支持会话ID管理"""
    
    def __init__(self, config_file: str = None, novel_dir: str = None):
        if config_file is None:
            from utils.paths import get_writable_config
            self.config_file = get_writable_config("config/coze_config.json")
        else:
            self.config_file = config_file
        
        self.config = self.load_config()
        self.base_url = self.config["base_url"]
        self.api_key = self.config["api_key"]
        self.agents = self.config["agents"]
        self.timeout = self.config.get("timeout", 60)
        self.max_retries = self.config.get("max_retries", 3)

        # 每本小说独立的 conversation_id 存储路径
        # 若传入 novel_dir，则从 <novel_dir>/conversations.json 读写；否则沿用 config 中的值
        self.novel_dir = novel_dir
        self._conv_file = os.path.join(novel_dir, "conversations.json") if novel_dir else None
        self._novel_conversations: Dict[str, str] = {}
        if self._conv_file:
            self._load_novel_conversations()

    def _load_novel_conversations(self):
        """从小说目录加载 conversation_id 映射"""
        if os.path.exists(self._conv_file):
            try:
                with open(self._conv_file, "r", encoding="utf-8") as f:
                    self._novel_conversations = json.load(f)
            except Exception:
                self._novel_conversations = {}

    def _save_novel_conversations(self):
        """将 conversation_id 映射持久化到小说目录"""
        os.makedirs(os.path.dirname(self._conv_file), exist_ok=True)
        with open(self._conv_file, "w", encoding="utf-8") as f:
            json.dump(self._novel_conversations, f, ensure_ascii=False, indent=2)

    def _get_conversation_id(self, agent_name: str) -> Optional[str]:
        """获取当前小说对应 agent 的 conversation_id"""
        if self._conv_file:
            return self._novel_conversations.get(agent_name)
        return self.agents.get(agent_name, {}).get("conversation_id")

    def _coze_user_content(self, agent_name: str, payload: Dict[str, Any]) -> str:
        from core.llm_agent_messages import resolve_coze_user_content
        return resolve_coze_user_content(agent_name, payload, novel_dir=self.novel_dir)
    
    def call_agent(self, agent_name: str, payload: Dict[str, Any], 
                   on_chunk: Optional[Callable[[str], None]] = None) -> Dict[str, Any]:
        """调用指定Agent - 严格同步执行，等待完整响应后返回"""
        
        if agent_name not in self.agents:
            raise ValueError(f"未知的Agent: {agent_name}")
        
        agent_info = self.agents[agent_name]
        bot_id = agent_info["id"]
        conversation_id = self._get_conversation_id(agent_name)
        
        print(f"🚀 开始调用 {agent_name} (ID: {bot_id})")
        start_time = time.time()
        
        for attempt in range(self.max_retries):
            try:
                print(f"📡 正在等待 {agent_name} 响应...")
                
                if on_chunk:
                    # 流式调用 - 等待完整流式响应完成
                    result = self.call_agent_stream(agent_name, bot_id, conversation_id, payload, on_chunk)
                else:
                    # 非流式调用 - 等待完整响应
                    result = self.call_agent_sync(agent_name, bot_id, conversation_id, payload)
                
                elapsed_time = time.time() - start_time
                print(f"✅ {agent_name} 调用完成 (耗时: {elapsed_time:.2f}秒)")
                print(f"📝 响应长度: {len(result.get('content', ''))} 字符")
                
                return result
                    
            except Exception as e:
                if attempt < self.max_retries - 1:
                    print(f"❌ {agent_name} 调用失败，第{attempt + 1}次重试: {str(e)}")
                    time.sleep(2 ** attempt)  # 指数退避
                    continue
                else:
                    print(f"💥 {agent_name} 调用最终失败: {str(e)}")
                    raise e
    
    def call_agent_stream(self, agent_name: str, payload: Dict[str, Any]) -> Dict[str, Any]:
            """流式调用Agent"""

            if agent_name not in self.agents:
                raise ValueError(f"未知的Agent: {agent_name}")

            agent_info = self.agents[agent_name]
            bot_id = agent_info["id"]
            conversation_id = self._get_conversation_id(agent_name)

            request_body = {
                "bot_id": bot_id,
                "user_id": "novel_system",
                "auto_save_history": True,
                "stream": True,
                "additional_messages": [{
                    "role": "user",
                    "content": self._coze_user_content(agent_name, payload),
                    "content_type": "text"
                }]
            }

            if conversation_id:
                request_body["conversation_id"] = conversation_id
                url = f"{self.base_url}/chat?conversation_id={conversation_id}"
                print(f'🔗 使用现有会话: {conversation_id}')
            else:
                url = f"{self.base_url}/chat"
                print('🆕 开始新会话')

            print(f'📤 发送流式请求到 {agent_name}...')

            headers = {
                'Authorization': f'Bearer {self.api_key}',
                'Content-Type': 'application/json',
                'Accept': 'text/event-stream'
            }

            response = requests.post(url, headers=headers, json=request_body, 
                                   stream=True, timeout=self.timeout)

            if not response.ok:
                error_text = response.text
                print(f'❌ Coze API 错误 ({response.status_code}): {error_text}')
                raise Exception(f'调用Agent失败: {response.status_text}')

            conversation_id_result = ''
            full_content = ''
            messageContent = ''

            print(f'📡 开始接收 {agent_name} 的流式响应...')

            try:
                # 边接收边解析，buffer 累积不完整的数据
                buffer = ""
                decoder = json.JSONDecoder()
                
                for chunk in response.iter_content(chunk_size=None, decode_unicode=False):
                    if not chunk:
                        continue
                    
                    try:
                        buffer += chunk.decode('utf-8')
                    except UnicodeDecodeError:
                        continue
                    
                    # 用 raw_decode 从 buffer 中逐个解析完整的JSON对象
                    while buffer:
                        # 跳到第一个 '{'
                        start = buffer.find('{')
                        if start == -1:
                            buffer = ""
                            break
                        
                        buffer = buffer[start:]  # 丢弃 '{' 之前的无关内容
                        
                        try:
                            data, end_pos = decoder.raw_decode(buffer)
                            buffer = buffer[end_pos:]  # 移除已解析的部分
                            # print(data)
                            # 保存conversation_id
                            if data.get('conversation_id'):
                                conversation_id_result = data['conversation_id']
                            
                            # 提取内容
                            if data.get('role') == 'assistant' and data.get('type') == 'answer' and data.get('content'):
                                messageContent = data['content']
                                full_content += messageContent
                                
                        except json.JSONDecodeError:
                            # JSON不完整，等待下一个chunk
                            break
                
                print(f'🏁 {agent_name} 流式响应结束')

            except Exception as e:
                print(f'❌ {agent_name} 流式响应错误: {e}')
                raise Exception(f'流式响应失败: {str(e)}')

            print(f'✅ {agent_name} 流式响应完成')
            print(full_content,'*******************')

            if conversation_id_result and conversation_id_result != conversation_id:
                self.save_conversation_id(agent_name, conversation_id_result)
            if not str(full_content or "").strip():
                raise ValueError(empty_llm_response_message(context_label=agent_name or "Agent"))
            return full_content
    
    def call_agent_sync(self, agent_name: str, bot_id: str, conversation_id: Optional[str], 
                       payload: Dict[str, Any]) -> Dict[str, Any]:
        """同步调用Agent - 等待完整响应"""
        
        # 构建请求体
        request_body = {
            "bot_id": bot_id,
            "user_id": "novel_system",
            "auto_save_history": True,
            "stream": False,
            "additional_messages": [{
                "role": "user",
                "content": self._coze_user_content(agent_name, payload),
                "content_type": "text"
            }]
        }
        
        # 构建URL和添加conversation_id
        if conversation_id:
            request_body["conversation_id"] = conversation_id
            url = f"{self.base_url}/chat?conversation_id={conversation_id}"
            print(f'🔗 使用现有会话: {conversation_id}')
        else:
            url = f"{self.base_url}/chat"
            print(f'🆕 开始新会话')
        
        print(f'📤 发送同步请求到 {agent_name}...')
        
        headers = {
            'Authorization': f'Bearer {self.api_key}',
            'Content-Type': 'application/json'
        }
        
        # 发送请求并等待完整响应
        response = requests.post(url, headers=headers, json=request_body, timeout=self.timeout)
        response.raise_for_status()
        
        print(f'📥 收到 {agent_name} 完整响应')
        
        result = response.json()
        
        # 提取conversation_id和内容
        new_conversation_id = result.get('conversation_id', '')
        
        # 根据Coze API的实际响应格式解析内容
        content = ''
        if "data" in result and "content" in result["data"]:
            content = result["data"]["content"]
        elif "messages" in result and len(result["messages"]) > 0:
            content = result["messages"][-1]["content"]
        elif "content" in result:
            content = result["content"]
        
        print(f'✅ {agent_name} 内容解析完成，长度: {len(content)} 字符')
        
        # 保存新的conversation_id
        if new_conversation_id and new_conversation_id != conversation_id:
            self.save_conversation_id(agent_name, new_conversation_id)
        
        return {"content": content, "conversation_id": new_conversation_id}
    
    def save_conversation_id(self, agent_name: str, conversation_id: str):
        """保存Agent的conversation_id - 若有 novel_dir 则存到小说目录，否则存到全局 config"""
        try:
            if self._conv_file:
                self._novel_conversations[agent_name] = conversation_id
                self._save_novel_conversations()
                print(f'已保存 {agent_name} 的会话ID到小说目录: {conversation_id}')
            else:
                self.config["agents"][agent_name]["conversation_id"] = conversation_id
                with open(self.config_file, 'w', encoding='utf-8') as f:
                    json.dump(self.config, f, ensure_ascii=False, indent=2)
                print(f'已保存 {agent_name} 的会话ID: {conversation_id}')
        except Exception as e:
            print(f'保存会话ID失败: {e}')
    
    def reset_conversation(self, agent_name: str):
        """重置Agent的会话ID"""
        if agent_name in self.agents:
            self.save_conversation_id(agent_name, None)
            print(f'已重置 {agent_name} 的会话')
    def reset_all_conversations(self):
        """重置所有Agent的会话ID"""
        for agent_name in self.agents:
            self.reset_conversation(agent_name)
        print('已重置所有Agent的会话')
    
    def load_config(self) -> Dict[str, Any]:
        """加载配置文件"""
        try:
            with open(self.config_file, 'r', encoding='utf-8') as f:
                return json.load(f)
        except FileNotFoundError:
            raise FileNotFoundError(f"配置文件不存在: {self.config_file}")
        except json.JSONDecodeError as e:
            raise ValueError(f"配置文件格式错误: {e}")

# 模拟客户端（用于测试）
class MockCozeClient(CozeClient):
    """模拟Coze客户端（用于测试）"""
    
    def __init__(self):
        # 不加载配置文件，使用模拟数据
        self.agents = {
            "OutlineAgent": {"conversation_id": None},
            "BlockOutlineAgent": {"conversation_id": None},
            "WriterAgent": {"conversation_id": None},
            "LogicCheckAgent": {"conversation_id": None},
            "StateUpdateAgent": {"conversation_id": None}
        }
    
    def call_agent(self, agent_name: str, payload: Dict[str, Any], 
                   on_chunk: Optional[Callable[[str], None]] = None) -> Dict[str, Any]:
        """模拟Agent调用"""
        
        print(f"📡 模拟调用 {agent_name}...")
        
        # 模拟conversation_id
        mock_conversation_id = f"mock_conv_{agent_name}_{int(time.time())}"
        
        # 根据不同Agent返回不同的模拟响应
        if agent_name == "OutlineAgent":
            content = self.mock_outline_response(payload)["content"]
        elif agent_name == "BlockOutlineAgent":
            content = self.mock_chapter_outline_response(payload)["content"]
        elif agent_name == "WriterAgent":
            content = self.mock_writer_response(payload)["content"]
        elif agent_name == "LogicCheckAgent":
            content = self.mock_logic_check_response(payload)["content"]
        elif agent_name == "StateUpdateAgent":
            content = self.mock_state_update_response(payload)["content"]
        else:
            content = f"模拟{agent_name}响应"
        
        # 如果有流式回调，模拟分块发送
        if on_chunk:
            chunks = [content[i:i+50] for i in range(0, len(content), 50)]
            for chunk in chunks:
                on_chunk(chunk)
                time.sleep(0.1)  # 模拟网络延迟
        
        return {"content": content, "conversation_id": mock_conversation_id}
    
    def save_conversation_id(self, agent_name: str, conversation_id: str):
        """模拟保存会话ID"""
        if agent_name in self.agents:
            self.agents[agent_name]["conversation_id"] = conversation_id
            print(f'模拟保存 {agent_name} 的会话ID: {conversation_id}')
    
    def reset_conversation(self, agent_name: str):
        """模拟重置会话"""
        if agent_name in self.agents:
            self.agents[agent_name]["conversation_id"] = None
            print(f'模拟重置 {agent_name} 的会话')

    def call_agent_stream(self, agent_name: str, payload: Dict[str, Any]) -> str:
        """与真实工作流一致：返回助手文本字符串。"""
        r = self.call_agent(agent_name, payload)
        if isinstance(r, dict):
            return str(r.get("content", "") or "")
        return str(r)

    def mock_outline_response(self, payload: Dict) -> Dict:
        """模拟大纲生成响应"""
        theme = payload.get("小说主题", "修仙")
        return {
            "content": json.dumps({
                "小说信息": {
                    "书名": f"{theme}传说",
                    "作者": "AI作家",
                    "类型": payload.get("小说类型", "玄幻"),
                    "总章节数": payload.get("目标章节数", 100)
                },
                "世界背景": {
                    "世界运行规则": f"这是一个{theme}的世界，灵气复苏，修行资源受宗门与规则共同约束。",
                    "核心矛盾来源": "资源配额稀缺与阶层封锁长期并存，底层修士上升路径被严格限制。",
                    "硬限制与代价": "破境需资源、因果与时间窗口三者齐备，越级行事会引发反噬或势力围剿。",
                    "认知层级": "前期见表层规则，中期揭示配额机制，后期触及秩序真相与重构代价。"
                },
                "金手指设置": {
                    "名称": "",
                    "作用": "",
                    "使用限制": ""
                },
                "力量体系": ["练气期", "筑基期", "金丹期", "元婴期", "化神期"],
                "核心人物": {
                    "主角": {
                        "姓名": "林天",
                        "性格": "坚韧不拔，重情重义",
                        "天赋": "拥有罕见的混沌体质"
                    }
                },
                "剧情主线": [
                    "觉醒篇：主角发现修仙世界，开始修炼",
                    "成长篇：历经磨难，实力快速提升"
                ],
                "卷结构": {
                    "第一卷 外门": {
                        "对应章节": "第1-40章",
                        "本卷主题句": "外门规则下立足，以试炼与资源之争换一线上升空间。",
                        "本卷核心驱动力": "主角须在限期试炼中保住外门身份，否则遣返无家；失败则失去修仙路与庇护。",
                        "本卷核心矛盾类型": "规则战 + 资源与分配权",
                        "本卷对抗推进": [
                            {
                                "势力或角色": "外门执事团",
                                "诉求": "维持既有配额秩序",
                                "主要手段": "规则压制与资源卡口",
                                "与主角关系变化": "忽视 -> 针对",
                                "卷末状态": "表面收敛，暗中继续施压"
                            }
                        ],
                        "故事概述": "入门立足，由杂役走到外门弟子前列。",
                        "主角等级变化": "练气二层 → 练气九层（圆满未筑基）",
                        "主角处境变化": "无依无靠的新人 → 外门中有小名气",
                        "卷剧情节拍": [
                            {
                                "约至章": "第1～8章左右",
                                "剧情": "踏入宗门山门，以杂役身份苦熬引气；在流言与克扣下勉强稳住练气二层，弄清外门淘汰规则。",
                                "主角修为锚点": "练气二层",
                                "局面变化": "身份被钉在底层，但获得最低限度合法居留与修炼名额。",
                                "期待调控": "加码（规则压顶，上升缝极窄）",
                            },
                            {
                                "约至章": "第10章左右",
                                "剧情": "限期试炼中冒死一搏，凭实绩冲榜；灵气反哺下冲进练气中段，却被资源派记恨。",
                                "主角修为锚点": "练气四层",
                                "局面变化": "师长侧目、同门嫉视并行动辄掣肘，资源倾向首次向主角偏移。",
                                "期待调控": "兑现（崭露头角）",
                            },
                            {
                                "约至章": "第25章左右",
                                "剧情": "旧怨引爆派系对立，主角在连环刁难受辱后转而结盟寒门弟子，以小换大守住修炼窗口。",
                                "主角修为锚点": "练气六层",
                                "局面变化": "外门小派系对立表面化，主角被贴上「不安分」标签，后续试炼恐遭联手阴招。",
                                "期待调控": "加码（隐患未除）",
                            },
                            {
                                "约至章": "第35章左右",
                                "剧情": "秘境名额争夺撕开外门底牌，主角被迫站队并独走险路夺一丝机缘，在生死线前借势摸到练气后期壁垒。",
                                "主角修为锚点": "练气七层",
                                "局面变化": "外门各脉为秘境撕破脸，主角筹码仍薄但拿到「入场」资格。",
                                "期待调控": "加码（秘境结果未定）",
                            },
                            {
                                "约至章": "本卷末/第38～40章左右",
                                "剧情": "秘境内外两线博弈爆发：弱者能否凭规则与实绩换公平？主角在角力中险胜一局，带伤吸收秘境微利，吐纳圆满、九层将破未破——筑基线已顶在喉咙口。",
                                "主角修为锚点": "练气九层（圆满未筑基）",
                                "局面变化": "外门中落下小小名号，换来下一轮筑基资源之争的门票与杀意；天劫与内门门槛悬顶。",
                                "期待调控": "兑现（憋屈后规则反杀之爽快）+ 加码（下一卷筑基关口）",
                            },
                        ],
                        "情绪锚点": [
                            {
                                "依附价值": "尊严与公平",
                                "目标情绪": "规则反杀之爽快",
                                "对应": "试炼结果扭转歧视链",
                            },
                            {
                                "依附价值": "生存与归属",
                                "目标情绪": "不安与期待并存",
                                "对应": "结怨与秘境赌注未清",
                            },
                        ],
                        "卷末期待位": "筑基资源已露苗头，但内门门槛与旧怨谁先有动作仍悬置。",
                        "本卷伏笔": ["神秘玉佩的来历"]
                    },
                    "第二卷 筑基路": {
                        "对应章节": "第41-80章",
                        "本卷主题句": "筑基关口前，资源、人情与天劫三重挤压。",
                        "本卷核心驱动力": "必须在宗门大考前完成筑基，否则被派往死局任务；时限内缺一环则前功尽弃。",
                        "本卷核心矛盾类型": "资源与分配权 + 身份与污名",
                        "故事概述": "闭关与战事交织，冲击筑基。",
                        "主角等级变化": "练气圆满 → 筑基初期",
                        "主角处境变化": "外门焦点 → 内门记名",
                        "卷剧情节拍": [
                            {
                                "约至章": "第41～48章左右",
                                "剧情": "筑基灵物与份额之争白热化，主角在账目与擂台双线押注，硬顶到练气圆满却遭污名构陷。",
                                "主角修为锚点": "练气圆满",
                                "局面变化": "成为外门焦点，也被套上「投机」污名，资源调度权实质落入对手派系。",
                                "期待调控": "加码（舆论+规则双杀）",
                            },
                            {
                                "约至章": "第50章左右",
                                "剧情": "闭关冲关一次失败，玄丹反噬、经脉受创；对手藉「合规审计」名蚕食配额，主角跌半步却未散功。",
                                "主角修为锚点": "半步筑基（受损）",
                                "局面变化": "信誉受损，短期内无法再从公帑申领主药，只能赌私线。",
                                "期待调控": "加码（破境受挫）",
                            },
                            {
                                "约至章": "第65章左右",
                                "剧情": "外敌与内鬼同时施压，以宗族人情债逼主角让渡筑基灵物；主角以假让换真情报，拉出一串关联交易。",
                                "主角修为锚点": "半步筑基（稳住伤势）",
                                "局面变化": "内外交逼公开化，主角在宗门戒律边缘反复横跳。",
                                "期待调控": "加码（赌命局成型）",
                            },
                            {
                                "约至章": "第72章左右",
                                "剧情": "贵人以身家担保牵线寒脉祖地补炼，窗口极短；主角在补救中重新压实道基，静待天劫一线。",
                                "主角修为锚点": "半步筑基（圆满待命）",
                                "局面变化": "天劫窗口被重新打开，但欠下难以清点的人情与把柄。",
                                "期待调控": "兑现（转机出现）",
                            },
                            {
                                "约至章": "本卷末/第75～80章左右",
                                "剧情": "筑基天劫/关隘前生死局：主角对战欲夺道者伙同内鬼，赌注是道基与名誉；劫火过后道台初筑，获准内门记名，却直接卷入更大宗门博弈的棋眼。",
                                "主角修为锚点": "筑基初期",
                                "局面变化": "由外门棋子升格为可被下注的变量，旧怨未销、新一层的执棋者已点名。",
                                "期待调控": "兑现（窒息后破局释然）+ 加码（内门大棋开局）",
                            },
                        ],
                        "情绪锚点": [
                            {
                                "依附价值": "诺言与复仇成本",
                                "目标情绪": "压抑后的释放",
                                "对应": "贵人牵线后的绝地反击窗口",
                            },
                            {
                                "依附价值": "公道",
                                "目标情绪": "敬畏",
                                "对应": "天劫关隘的生死一瞬",
                            },
                        ],
                        "卷末期待位": "内门博弈的推手仅露一角，下一卷谁主棋局未明。",
                        "本卷伏笔": ["内门老者真实立场"]
                    },
                },
            }, ensure_ascii=False)
        }
    
    def mock_chapter_outline_response(self, payload: Dict) -> Dict:
        """模拟章节细纲响应"""
        chapter_num = payload.get("目标章节号", 1)
        return {
            "content": json.dumps({
                "章节名称": f"第{chapter_num}章：命运的转折",
                "剧情发展": f"主角在第{chapter_num}章中遇到重要转折点，实力得到提升",
                "新角色": {f"神秘老者{chapter_num}": "给主角指点的高人"},
                "新地点": {f"秘境{chapter_num}": "充满机缘的神秘之地"},
                "关键事件": ["主角遇到强敌", "获得珍贵功法", "实力突破"],
                "伏笔": ["神秘令牌的出现", "远古传说的提及"]
            }, ensure_ascii=False)
        }
    
    def mock_writer_response(self, payload: Dict) -> Dict:
        """模拟写作响应（与 WriterAgent 约定一致：严格 JSON，含 章节名称 + 正文）"""
        n = payload.get("目标章节号", 1)
        chapter_name = f"第{n}章·悬崖悟道"

        body = f"""林天站在悬崖边缘，望着远方的云海翻滚，心中涌起一阵莫名的感动。

"这就是修仙者的世界吗？"他轻声自语道。

突然，一道金光从天而降，直接射入了他的体内。林天感到一股前所未有的力量在体内涌动，仿佛有什么东西正在觉醒。

"年轻人，你终于来了。"一个苍老的声音在他脑海中响起。

（本章完·模拟正文不少于最小字数时可再扩写）"""

        return {
            "content": json.dumps({
                "章节名称": chapter_name,
                "正文": body,
            }, ensure_ascii=False)
        }
    
    def mock_logic_check_response(self, payload: Dict) -> Dict:
        """模拟逻辑检查响应"""
        return {
            "content": json.dumps({
                "通过": True,
                "问题列表": [],
                "修改建议": [],
                "严重程度": "无问题",
                "评分": 95
            }, ensure_ascii=False)
        }
    
    def mock_state_update_response(self, payload: Dict) -> Dict:
        """模拟状态更新响应"""
        chapter_num = payload.get("章节号", 1)
        return {
            "content": json.dumps({
                "当前章节": f"第{chapter_num}章",
                "当前地点": "悬崖之巅",
                "故事走向": "主角获得仙人传承，开始修仙之路",
                "角色更新": {
                    "林天": {
                        "状态": "获得《混沌诀》传承",
                        "实力": "练气期初期",
                        "位置": "悬崖边"
                    }
                },
                "新增伏笔": [
                    "《混沌诀》的真正威力",
                    "仙人残魂的身份之谜"
                ]
            }, ensure_ascii=False)
        }