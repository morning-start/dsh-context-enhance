/**
 * Turn a catalog skill into a runtime skill definition for `ctx.skills.register`.
 *
 * Tool names in the body are resolved against the actual MCP server key chosen
 * for this activation: `{{tool:<toolName>}}` becomes
 * `mcp__<serverName>__<toolName>`. That keeps a skill correct even when
 * the preferred serverName was taken and the hub registered under a fallback.
 */

// MCP tool names may contain hyphens and dots (Context7 exposes
// `resolve-library-id` / `query-docs`), so keep the placeholder grammar wider
// than JavaScript identifiers.
const TOOL_PLACEHOLDER = /\{\{tool:([A-Za-z0-9_.-]+)\}\}/g

export function providerToolName(serverName, rawToolName) {
  return `mcp__${serverName}__${rawToolName}`
}

/**
 * @param {object} provider Catalog provider.
 * @param {object} skill Catalog skill.
 * @param {string} serverName The MCP server key this activation uses.
 */
export function buildSkillRegistration(provider, skill, serverName) {
  let content = skill.content
    .replaceAll('{{server}}', serverName)
    .replace(TOOL_PLACEHOLDER, (_match, tool) => providerToolName(serverName, tool))
  if (provider.skillNote !== '') {
    const note = provider.skillNote.replaceAll('{{server}}', serverName)
    content = `${note}\n\n${content}`
  }
  return {
    name: skill.name,
    description: skill.description,
    content,
    source: 'bundled',
    provider: 'context-enhance',
    invocation: { modelInvocable: true, userInvocable: true },
    path: skill.file,
    resourceBase: { kind: 'directory', path: skill.dir },
  }
}
