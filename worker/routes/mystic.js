import { jsonRes } from "../lib/http.js";

// POST /mystic-bridge — MYSTIC MCPサーバーブリッジ
export async function handleMysticBridge({ env, corsH, body }) {
  var mysticTool = body.tool;
  var mysticArgs = body.arguments || {};

  var MYSTIC_TOOLS = [
    "star_reading", "tarot_draw", "numerology", "lucky_color", "oracle_message",
    "past_life", "guardian_star", "dream_reading", "compatibility", "soul_mission",
    "moon_journal", "aura_reading", "chakra_check", "power_stone", "angel_number",
    "spirit_animal", "mandala_reading", "rune_reading", "i_ching", "biorhythm",
    "celtic_cross", "yearly_forecast", "monthly_fortune", "love_oracle", "career_reading",
    "health_energy", "wealth_flow", "mercury_retrograde", "numerology_name", "cosmic_timing"
  ];
  if (!mysticTool || MYSTIC_TOOLS.indexOf(mysticTool) === -1) {
    return jsonRes({ error: "invalid tool. allowed: " + MYSTIC_TOOLS.join(", ") }, 400, corsH);
  }

  try {
    var mcpRes = await env.MYSTIC.fetch("https://tomu-mystic-worker/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: mysticTool,
          arguments: mysticArgs,
        },
      }),
    });

    var mcpText = await mcpRes.text();
    var mcpData;
    try {
      mcpData = JSON.parse(mcpText);
    } catch (e) {
      return jsonRes({ error: "MYSTIC MCP returned non-JSON", status: mcpRes.status, detail: mcpText }, 502, corsH);
    }

    if (mcpData.error) {
      return jsonRes({ error: "MYSTIC MCP error", detail: mcpData.error }, mcpRes.status, corsH);
    }

    return jsonRes(mcpData.result !== undefined ? mcpData.result : mcpData, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Worker error", detail: err.message }, 500, corsH);
  }
}
