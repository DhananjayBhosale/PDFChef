// The Tools home screen, mounted and used as a person would.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '../../services/i18n/core.ts';
import * as toolSearch from '../../services/toolSearch.ts';
import english from '../../services/i18n/en-US.ts';
import { openScreen, type Node } from './screenHarness.ts';

const home = (options: { history?: boolean; monetization?: object } = {}) => {
  const visited: unknown[][] = [];
  const screen = openScreen('components/Tools/Dashboard.tsx', 'Dashboard', {
    core,
    toolSearch,
    toolCatalog: 'components/Tools/toolCatalog.ts',
    keys: 'components/UI/keys.ts',
    react_i18n: { useI18n: () => ({ revision: 0 }) },
    'react-router-dom': { useNavigate: () => (...args: unknown[]) => visited.push(args), Link: function Link() {} },
    useWorkspaceRuntime: { useHaptics: () => () => undefined, useWorkspacePlatform: () => ({}) },
    useMonetization: { useMonetization: () => ({ available: false, ...options.monetization }) },
    workspace: {
      getWorkspaceSettings: () => ({ keepLocalHistory: options.history ?? true }),
      getRecentTools: () => [{ path: '/merge' }],
    },
  });
  screen.open();
  const search = () => screen.all('input').find((input) => input.props.id === 'tool-search')!.props;
  const type = async (value: string) => { search().onChange({ target: { value } }); await screen.settle(1); };
  const rows = (): string[] => screen.all('ToolRow').map((row: Node) => row.props.tool.path);
  const recentHeading = () => screen.all('h2').find((heading) => screen.text(heading) === english['home.recentTools']);
  return { screen, visited, search, type, rows, recentHeading };
};

test('Home opens with Create PDF and Read PDF first', () => {
  assert.deepEqual(home().rows().slice(0, 2), ['/make-pdf', '/view']);
});

test('a screen reader hears how many tools a search found, and for which words', async () => {
  const { screen, type, rows } = home();
  await type('merge');
  const status = screen.all('p').find((line) => line.props.role === 'status')!;
  const said = screen.text(status);
  assert.match(said, /merge/);
  assert.match(said, new RegExp(`\\b${rows().length}\\b`));
});

test('Enter in the Home search opens the first match of what was typed', async () => {
  const { visited, search, type } = home();
  await type('merge');
  search().onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} });
  assert.deepEqual(visited, [['/merge', { state: undefined }]]);
});

test('Enter in the Home search stays in the chosen category', async () => {
  const { screen, visited, search, type, rows } = home();
  await type('pdf');
  const everywhere = rows()[0];
  screen.all('button').find((button) => screen.text(button).startsWith(english['category.Secure']))!.props.onClick();
  await screen.settle(1);
  assert.notEqual(rows()[0], everywhere, 'the category changes what comes first');
  search().onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} });
  assert.deepEqual(visited.map(([path]) => path), [rows()[0]]);
});

test('"Recently used" is not shown to someone who turned history off', () => {
  assert.ok(home().recentHeading(), 'with history on it is there');
  assert.equal(home({ history: false }).recentHeading(), undefined);
});

test('Home does not say 0 free jobs while the App Store is still answering', () => {
  const line = (monetization: object) => {
    const { screen } = home({ monetization: { available: true, access: null, ...monetization } });
    return screen.all('p').map((node) => screen.text(node)).join(' ');
  };
  const none = core.t('dashboard.full.job.left.in.this.7.day.252761', { v0: 0, count: 0 });
  assert.doesNotMatch(line({ loading: true }), /job/);
  assert.ok(line({ loading: false }).includes(none), 'once it answered, the count is shown');
});
