"""
Agent接口模块
"""

from .outline_agent import generate_outline
from .writer_agent import generate_chapter_content
from .logic_check_agent import check_chapter_logic, check_chapter_quality
from .state_update_agent import update_world_state

__all__ = [
    'generate_outline',
    'generate_chapter_content',
    'check_chapter_logic',
    'check_chapter_quality',
    'update_world_state'
]