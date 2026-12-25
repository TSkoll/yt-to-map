import { readFileSync } from "node:fs";
import { Plugin, Skill } from "@opencode/plugin";
import { BUNDLED_SKILL_PATH, PLUGIN_ID, SKILL_ID } from "./constants";
import { registerTools } from "./tools";

function readSkill(): { content: string; description: string; path: string } {
  const content = readFileSync(BUNDLED_SKILL_PATH, "utf8");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  let description = "";
  if (match) {
    const descMatch = /^description:\s*(.+)$/m.exec(match[1]);
    if (descMatch) description = descMatch[1].trim().replace(/^["']|["']$/g, "");
  }
  return { content, description, path: BUNDLED_SKILL_PATH };
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const skill = readSkill();

    await ctx.skill.transform((editor) => {
      editor.add({
        id: Skill.ID.make(SKILL_ID),
        name: Skill.Name.make("osu! Map Generator"),
        description: skill.description,
        autoinvoke: true,
        path: Skill.Info.fields.path.make(skill.path),
        content: skill.content,
      });
    });

    await registerTools(ctx);
  },
});
