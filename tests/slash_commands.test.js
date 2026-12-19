import assert from 'node:assert/strict';
import test from 'node:test';
import { commandsForQuotaSource } from '../src/renderer/slash-commands.js';

const sessionCommands = [
  'mcp', 'persistent', 'review-mode', 'side', 'fork', 'init', 'compact', 'archive',
  'service-tier:priority', 'service-tier:ultrafast', 'reasoning', 'new', 'pet', 'model',
  'delete', 'goal', 'sketch', 'pin', 'plan-mode', 'rename',
];
const desktopCommands = ['page', 'slides', 'sheet', 'canvas', 'share', 'feedback', 'memories'];

test('the independent desktop session keeps its native slash options and handlers', () => {
  const commands = [...sessionCommands, ...desktopCommands, 'usage', 'status'].map(id => ({ id }));
  assert.equal(commandsForQuotaSource(commands, 'local', 'zh-CN'), commands);
  assert.equal(commandsForQuotaSource(commands, 'other-host', 'zh-CN'), commands);
});

test('CLI slash options keep session actions and use the CLI status handler for usage', async () => {
  const opened = [];
  const session = sessionCommands.map(id => ({ id, onSelect() { opened.push(id); } }));
  const status = { id: 'status', onSelect() { opened.push('cli-status'); } };
  const desktop = desktopCommands.map(id => ({ id, onSelect() { assert.fail(id); } }));
  const usage = { id: 'usage', onSelect() { assert.fail('Desktop billing opened in CLI mode'); } };
  const commands = commandsForQuotaSource([...session, ...desktop, usage, status], 'cpn-cli-quota', 'zh-CN');
  assert.deepEqual(commands.map(command => command.id), [...sessionCommands, 'usage', 'status']);
  assert.deepEqual(commands.slice(0, session.length), session);
  const entry = commands.find(command => command.id === 'usage');
  assert.equal(entry.title, '主 CLI 用量');
  await entry.onSelect();
  assert.deepEqual(opened, ['cli-status']);
});

test('CLI usage does not fall back to desktop billing when status is unavailable', () => {
  const usage = { id: 'usage', onSelect() { assert.fail(); } };
  assert.deepEqual(commandsForQuotaSource([usage], 'cpn-cli-quota', 'en'), []);
});
