// The Recent screen, mounted and used as a person would. The store under it is a stand-in.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '../../services/i18n/core.ts';
import * as errors from '../../services/i18n/errors.ts';
import * as format from '../../components/UI/format.ts';
import english from '../../services/i18n/en-US.ts';
import { openScreen, type Node } from './screenHarness.ts';

type Row = { entry: Record<string, unknown> & { id: string; name: string }; available: boolean; document: null };

const row = (id: string): Row => ({
  entry: { id, documentRef: null, name: `${id}.pdf`, mimeType: 'application/pdf', toolId: '/merge', createdAt: 1, outputSizeBytes: 2000 },
  available: true,
  document: null,
});

/** Rows whose id starts with "kept" can be taken back after a delete; the others cannot. */
const recent = (platform: Record<string, unknown> = {}) => {
  const calls: unknown[][] = [];
  const haptics: string[] = [];
  let reloads = 0;
  const spy = (name: string, result?: (target: any) => unknown) => async (target?: any) => {
    calls.push([name, target?.entry?.id ?? target?.id ?? target]);
    return result?.(target);
  };
  const rows = [row('kept-a'), row('kept-b'), row('gone-c')];
  const store = {
    capabilities: { separateClearActions: true },
    records: { delete: spy('delete'), clearRecords: spy('clearRecords'), clearDocuments: spy('clearDocuments') },
    recordRecovery: {
      abilitiesFor: (record: Row) => ({ rename: true, reversibleDelete: record.entry.id.startsWith('kept'), limitation: null }),
      deleteReversibly: spy('deleteReversibly', (target) => ({ id: target.entry.id, expiresAt: Date.now() + 60_000 })),
      restore: spy('restore'),
    },
    save: spy('save'),
    rename: spy('rename'),
    ...platform,
  };
  const screen = openScreen('components/Pages/RecentPage.tsx', 'RecentPage', {
    core, errors, format,
    keys: 'components/UI/keys.ts',
    toolCatalog: 'components/Tools/toolCatalog.ts',
    'react-router-dom': { useNavigate: () => () => undefined },
    useOpenedPdf: { useOpenedPdf: () => ({}) },
    useWorkspaceRuntime: {
      useWorkspacePlatform: () => store,
      useRecentRecords: () => ({ state: { status: 'ready', value: rows }, refresh: async () => { reloads += 1; } }),
      useHaptics: () => (signal: string) => haptics.push(signal),
      recordAbilities: (_: unknown, record: Row) => store.recordRecovery.abilitiesFor(record),
      knownSpaceSaved: () => ({ known: 0, bytes: 0 }),
    },
  });
  screen.open();
  const button = (label: string) => screen.all('Button').find((node) => screen.text(node) === label)?.props;
  const press = async (label: string) => {
    const found = button(label);
    assert.ok(found, `no "${label}" button`);
    found.onClick();
    await screen.settle();
  };
  const rowProps = (id: string) => screen.all('RecentRow').find((node: Node) => node.props.record.entry.id === id)!.props;
  /** Opens the row's menu and presses one of its actions. */
  const action = async (id: string, label: string) => {
    rowProps(id).onOpenActions(rows.find((item) => item.entry.id === id));
    await screen.settle(1);
    screen.all('SheetRow').find((node) => screen.text(node) === label)!.props.onClick();
    await screen.settle();
  };
  const asked = () => screen.all('ConfirmSheet').filter((node) => node.props.open).map((node) => node.props);
  /** The line above the list, without the Undo button. */
  const said = () => screen.text(screen.all('div').find((node) => node.props.role === 'status'));
  const undo = english['recent-page.undo.delete.bff260'];
  return { screen, calls, haptics, reloads: () => reloads, rows, button, press, rowProps, action, asked, said, undo };
};

const DELETE = english['recent-page.delete.e2d0a5'];

test('only a row that can be restored is deleted without a question', async () => {
  const { screen, calls, action, asked, button, undo } = recent();
  await action('gone-c', DELETE);
  assert.deepEqual(calls, [], 'a permanent delete waits for the answer');
  assert.equal(asked().length, 1);
  await asked()[0].onConfirm();
  await screen.settle();
  assert.deepEqual(calls, [['delete', 'gone-c']]);
  assert.equal(button(undo), undefined);
  await action('kept-a', DELETE);
  assert.equal(asked().length, 0);
  assert.deepEqual(calls.at(-1), ['deleteReversibly', 'kept-a']);
  assert.ok(button(undo));
  screen.close();
});

test('a delete that fails says so', async () => {
  const { screen, haptics, action, asked, said } = recent({ records: { delete: async () => { throw new Error('busy'); } } });
  await action('gone-c', DELETE);
  await asked()[0].onConfirm();
  await screen.settle();
  assert.ok(said().includes(english['recent-page.that.result.could.not.be.deleted.602fa7']), said());
  assert.deepEqual(haptics, ['error']);
  screen.close();
});

test('the list is read again after a delete, an Undo and a rename', async () => {
  const { screen, reloads, action, press, undo } = recent();
  await action('kept-a', DELETE);
  assert.equal(reloads(), 1);
  await press(undo);
  assert.equal(reloads(), 2);
  await action('kept-a', english['recent-page.rename.3064d7']);
  await press(english['recent-page.save.name.b72972']);
  assert.equal(reloads(), 3);
  screen.close();
});

test('a later delete that fails does not take away the earlier Undo', async () => {
  const receipts: unknown[] = [];
  const { screen, action, press, button, undo } = recent({
    recordRecovery: {
      abilitiesFor: () => ({ rename: true, reversibleDelete: true, limitation: null }),
      deleteReversibly: async (target: Row) => {
        if (target.entry.id === 'kept-b') throw new Error('busy');
        return { id: target.entry.id, expiresAt: Date.now() + 60_000 };
      },
      restore: async (receipt: { id: string }) => { receipts.push(receipt.id); },
    },
  });
  await action('kept-a', DELETE);
  await action('kept-b', DELETE);
  assert.ok(button(undo), 'the first delete can still be taken back');
  await press(undo);
  assert.deepEqual(receipts, ['kept-a']);
  screen.close();
});

test('an Undo that fails stays on screen to be tried again', async () => {
  let works = false;
  const restored: string[] = [];
  const { screen, action, press, button, undo } = recent({
    recordRecovery: {
      abilitiesFor: () => ({ rename: true, reversibleDelete: true, limitation: null }),
      deleteReversibly: async () => ({ id: 'kept-a', expiresAt: Date.now() + 60_000 }),
      restore: async (receipt: { id: string }) => { if (!works) throw new Error('busy'); restored.push(receipt.id); },
    },
  });
  const again = english['recent-page.try.undo.again.eb95e0'];
  await action('kept-a', DELETE);
  await press(undo);
  assert.ok(button(again));
  works = true;
  await press(again);
  assert.deepEqual(restored, ['kept-a']);
  assert.equal(button(again), undefined);
  screen.close();
});

test('an Undo pressed too late says so and restores nothing', async (context) => {
  const { screen, calls, action, button, said, undo } = recent();
  await action('kept-a', DELETE);
  const late = button(undo)!;
  const now = Date.now();
  context.mock.method(Date, 'now', () => now + 120_000);
  late.onClick();
  await screen.settle();
  assert.ok(!calls.some(([name]) => name === 'restore'));
  assert.ok(said().includes(english['recent-page.the.time.to.undo.has.passed.so.d77970']));
  screen.close();
});

test('deleting a mixed selection says how much it frees and that one cannot be undone', async () => {
  const { screen, calls, rows, rowProps, press, asked } = recent();
  rowProps('kept-a').onLongPress(rows[0]);
  await screen.settle(1);
  rowProps('gone-c').onToggleSelected(rows[2]);
  await screen.settle(1);
  await press(english['recent-page.delete.selected.d2ab5d']);
  assert.deepEqual(calls, []);
  const [question] = asked();
  assert.ok(question.description.includes(format.formatBytes(4000)), question.description);
  assert.ok(question.description.includes(english['recent-page.one.of.them.cannot.be.undone.9f0ace']), question.description);
  screen.close();
});

test('Clear all clears the list, and takes the standing Undo with it', async () => {
  const { screen, calls, action, press, asked, button, undo } = recent();
  await action('kept-a', DELETE);
  await press(english['recent-page.clear.all.29a390']);
  assert.match(asked()[0].description, /cannot be undone/);
  assert.ok(!asked()[0].description.includes(english['recent-page.the.list.of.what.you.made.stays.d6827e']), asked()[0].description);
  await asked()[0].onConfirm();
  await screen.settle();
  assert.deepEqual(calls.slice(1), [['clearRecords', undefined]]);
  assert.equal(button(undo), undefined);
  screen.close();
});

test('"Delete files only" deletes the files and leaves the list', async () => {
  const { screen, calls, press, asked, button, undo } = recent();
  await press(english['recent-page.delete.files.only.911496']);
  assert.match(asked()[0].description, /cannot be undone/);
  assert.ok(asked()[0].description.includes(english['recent-page.the.list.of.what.you.made.stays.d6827e']), asked()[0].description);
  await asked()[0].onConfirm();
  await screen.settle();
  assert.deepEqual(calls, [['clearDocuments', undefined]]);
  assert.equal(button(undo), undefined);
  screen.close();
});

test('Save a copy says the name the copy really got', async () => {
  const { action, said } = recent({ save: async () => ({ savedName: 'kept-a (1).pdf' }) });
  await action('kept-a', english['recent-page.save.a.copy.2c2a76']);
  assert.ok(said().includes('kept-a (1).pdf'), said());
});

test('closing the save picker is not reported as a failure', async () => {
  const { haptics, action, said } = recent({ save: async () => { throw new DOMException('closed', 'AbortError'); } });
  await action('kept-a', english['recent-page.save.a.copy.2c2a76']);
  assert.equal(said(), '');
  assert.deepEqual(haptics, []);
});

test('a renamed PDF keeps its ".pdf"', async () => {
  const names: string[] = [];
  const { screen, action, press } = recent({ rename: async (_: Row, name: string) => { names.push(name); } });
  await action('kept-a', english['recent-page.rename.3064d7']);
  screen.all('input').find((input) => input.props.id === 'recent-rename')!.props.onChange({ target: { value: 'March' } });
  await screen.settle(1);
  await press(english['recent-page.save.name.b72972']);
  assert.deepEqual(names, ['March.pdf']);
  screen.close();
});

test('a rename that fails keeps the sheet and the typed name, and says so', async () => {
  const { screen, action, press } = recent({ rename: async () => { throw new Error('The name is taken'); } });
  const sheet = () => screen.all('Sheet').find((node) => node.props.title === english['recent-page.rename.3064d7'])!.props;
  await action('kept-a', english['recent-page.rename.3064d7']);
  const field = () => screen.all('input').find((input) => input.props.id === 'recent-rename')!.props;
  assert.equal(field().maxLength, format.filenameStemLimit('.pdf'));
  field().onChange({ target: { value: 'March' } });
  await screen.settle(1);
  await press(english['recent-page.save.name.b72972']);
  assert.equal(sheet().open, true);
  assert.equal(field().value, 'March');
  assert.equal(screen.all('StatusLine').filter((node) => node.props.tone === 'danger').length, 1);
});
