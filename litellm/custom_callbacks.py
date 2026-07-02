import json
import logging
from typing import Any

from litellm.integrations.custom_logger import CustomLogger


logger = logging.getLogger("litellm.tool_visibility")


def _compact_json(value: Any) -> str:
    return json.dumps(value, default=str, ensure_ascii=True, separators=(",", ":"))


def _tool_name(tool: Any) -> str:
    if isinstance(tool, str):
        return tool

    if not isinstance(tool, dict):
        return str(tool)

    function = tool.get("function")
    if isinstance(function, dict) and function.get("name"):
        return str(function["name"])

    if tool.get("name"):
        return str(tool["name"])

    return _compact_json(tool)


class ToolVisibilityLogger(CustomLogger):
    async def async_log_success_event(self, kwargs, response_obj, start_time, end_time):
        optional_params = kwargs.get("optional_params") or {}
        tools = optional_params.get("tools")
        tool_choice = optional_params.get("tool_choice")

        if tools is None and tool_choice is None:
            logger.info("LiteLLM tool visibility: no request-level tools/tool_choice on this model call")
            return

        tool_names = [_tool_name(tool) for tool in tools or []]
        logger.info(
            "LiteLLM tool visibility: tools=%s tool_choice=%s",
            _compact_json(tool_names),
            _compact_json(tool_choice),
        )


tool_visibility_logger = ToolVisibilityLogger()
