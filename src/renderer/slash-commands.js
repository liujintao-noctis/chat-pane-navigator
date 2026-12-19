// These desktop services use the signed-in desktop identity. In particular,
// importing Memories would put the desktop account's data in the CLI session.
const desktopAccountCommands = new Set(['page', 'slides', 'sheet', 'canvas', 'share', 'feedback', 'memories']);

export function commandsForQuotaSource(commands, hostId, language) {
  if (hostId !== 'cpn-cli-quota') return commands;

  const status = commands.find(command => command.id === 'status');
  const useChinese = language?.startsWith('zh');
  return commands.flatMap(command => {
    if (desktopAccountCommands.has(command.id)) return [];
    if (command.id !== 'usage') return [command];
    if (!status?.onSelect) return [];

    return [{
      ...status,
      id: 'usage',
      title: useChinese ? '主 CLI 用量' : 'Main CLI usage',
      description: useChinese ? '查看当前主 CLI 账号的额度和重置时间' : 'Show the main CLI account’s usage and reset times',
      searchAliases: [...(command.searchAliases ?? []), '用量', 'billing'],
      Icon: command.Icon,
    }];
  });
}
