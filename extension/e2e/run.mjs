// Smoke tests against the real browser-action popup.
//
// Run with: pnpm --filter extension e2e   (builds first, then drives Chrome)
//
// Deliberately few and deliberately end-to-end. These cover the behaviours that
// CI cannot see, because CI type-checks, builds and unit-tests a popup nobody
// opens — and every one of those passed while dragging was completely broken.
//
// Every assertion runs against the popup window. A tab may be used to *seed*
// state, because writing twenty-one days of habit history needs a scriptable
// page that stays open, but nothing is ever asserted there: a tab does not
// reproduce popup-window behaviour, which is the entire reason this file
// exists.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';

import { PopupClosedError, launch, openPopup, openTab, resetStorage, sleep } from './driver.mjs';
import {
  EXPORT_VIA_UI,
  READ_CHALLENGE_SKIPS,
  READ_TODAY_DONE,
  READ_CHALLENGE_STARTS,
  READ_ACHIEVEMENTS,
  READ_CHALLENGE_COMPLETION,
  READ_PERSISTED_SHAPE,
  SEED_HABIT_HISTORY,
  TASK_ORDER,
  createChallengeHabit,
  openBackupPage,
  seedTasks,
} from './fixtures.mjs';

const EXTENSION_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

const results = [];
function check(name, passed, detail = '') {
  results.push({ name, passed, detail });
  console.log(`${passed ? '  ok' : 'NOT OK'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

async function testDraftProject(browser) {
  const popup = await seedThenOpenPopup(browser, tab => seedTasks(tab, []));
  await sleep(1200);
  const rows = store => popup.js(`new Promise((resolve, reject) => {
    const req = indexedDB.open('pomodoso');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const query = db.transaction('${store}').objectStore('${store}').getAll();
      query.onsuccess = () => resolve(query.result);
      query.onerror = () => reject(query.error);
      db.close();
    };
  })`);
  const begin = async () => {
    await popup.js(`document.querySelector('button[aria-label="Add task"]').click()`);
    await sleep(300);
    await popup.call('Input.insertText', { text: 'Draft task' });
    await popup.clickButton('/^Personal$/');
    await popup.clickButton('/Add project/');
    await popup.clickButton('/No project/');
  };
  for (const cancel of [true, false]) {
    await begin();
    await popup.clickButton('/New project/');
    await sleep(250);
    await popup.call('Input.insertText', { text: 'Draft project' });
    await popup.js(`[...document.querySelectorAll('button')].filter(b => b.innerText.trim() === 'Save').at(-1).click()`);
    await sleep(250);
    check('draft: project is selected but not persisted', await popup.js(`document.body.innerText.includes('Draft project')`) && !(await rows('projects')).length && !(await rows('tasks')).length);
    if (cancel) {
      await popup.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
      await sleep(300);
      check('draft: Escape discards both records', await popup.js(`!!document.querySelector('button[aria-label="Add task"]')`) && !(await rows('projects')).length && !(await rows('tasks')).length);
    } else {
      await popup.clickButton('/Schedule for a day/');
      await popup.clickButton('/Tomorrow/');
      check('draft: one-off schedule selected', await popup.js(`document.body.innerText.includes('Moves into Today')`));
      await popup.clickButton('/Add recurrence/');
      await popup.js(`[...document.querySelectorAll('button')].filter(b => b.innerText.trim() === 'Save').at(-1).click()`);
      await sleep(250);
      await popup.clickButton('/^Save$/');
      await sleep(600);
      const tasks = await rows('tasks');
      check('draft: recurrence replaces the one-off date', tasks[0]?.recurrence && !tasks[0].scheduledFor);
      const projects = await rows('projects');
      check('draft: saves one task and its project together', tasks.length === 1 && projects.length === 1 && tasks[0].projectId === projects[0].id && tasks[0].workspaceId === projects[0].workspaceId);
    }
  }
  await begin();
  check('draft: existing projects are selectable but not editable', await popup.js(`document.body.innerText.includes('Draft project') && !document.querySelector('button[title="Edit project"]')`));
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

/** "Add to" in the new-task form: each choice lands where it says, or nowhere. */
async function testDraftPlacement(browser) {
  const popup = await seedThenOpenPopup(browser, async tab => {
    await seedTasks(tab, []);
    await tab.js(`new Promise((resolve, reject) => {
      const req = indexedDB.open('pomodoso');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('settings', 'readwrite');
        tx.objectStore('settings').put({ key: 'max_priorities', value: 1 });
        tx.oncomplete = () => { db.close(); resolve(true); };
        tx.onerror = () => reject(tx.error);
      };
    })`);
  });
  await sleep(1200);
  const rows = store => popup.js(`new Promise((resolve, reject) => {
    const req = indexedDB.open('pomodoso');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const query = db.transaction('${store}').objectStore('${store}').getAll();
      query.onsuccess = () => resolve(query.result);
      query.onerror = () => reject(query.error);
      db.close();
    };
  })`);
  const selected = () => popup.js(`document.querySelector('[aria-label="Add to"] [aria-pressed="true"]')?.innerText`);
  const begin = async title => {
    await popup.js(`document.querySelector('button[aria-label="Add task"]').click()`);
    await sleep(300);
    await popup.call('Input.insertText', { text: title });
    await popup.clickButton('/^Personal$/');
  };
  const save = async () => { await popup.clickButton('/^Save$/'); await sleep(600); };
  const placeOf = async title => {
    const task = (await rows('tasks')).find(t => t.title === title);
    if (!task) return 'missing';
    const orders = await rows('taskOrders');
    const inList = key => orders.some(o => o.wsId === task.workspaceId && (o[key] ?? []).includes(task.id));
    return [inList('priorityIds') && 'priority', inList('todayIds') && 'today'].filter(Boolean).join('+') || 'backlog';
  };

  await begin('Cancelled draft');
  await popup.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await sleep(300);
  check('placement: cancel leaves no task and no order',
    !(await rows('tasks')).length && (await rows('taskOrders')).every(o => !o.todayIds.length && !o.priorityIds.length));

  await begin('From Today');
  check('placement: Today is preselected from Today', await selected() === 'Today');
  await popup.clickButton('/Schedule for a day/');
  await popup.clickButton('/Tomorrow/');
  check('placement: picking a date moves the choice to Backlog', await selected() === 'Backlog');
  await popup.clickButton('/^Today$/');
  check('placement: picking Today clears the date', await popup.js(`!document.body.innerText.includes('Moves into Today')`));
  await save();
  check('placement: a task added from Today lands in Today', await placeOf('From Today') === 'today');

  await begin('A priority');
  await popup.js(`[...document.querySelectorAll('[aria-label="Add to"] button')].find(b => b.innerText === 'Priority').click()`);
  await save();
  check('placement: Priority lands in priorities only', await placeOf('A priority') === 'priority');

  await begin('Over the limit');
  check('placement: a full Priority is disabled and says why', await popup.js(
    `[...document.querySelectorAll('[aria-label="Add to"] button')].find(b => b.innerText === 'Priority').disabled && document.body.innerText.includes('Priorities full (max 1)')`));
  await popup.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await sleep(300);

  await popup.clickButton('/^Tasks$/');
  await sleep(500);
  await begin('From Tasks');
  check('placement: Backlog is preselected from Tasks', await selected() === 'Backlog');
  await save();
  check('placement: a task added from Tasks stays in the backlog', await placeOf('From Tasks') === 'backlog');
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

/** Row centres of the sortable rows currently rendered. */
const SORTABLE_ROWS = `JSON.stringify(
  [...document.querySelectorAll('[aria-roledescription="sortable"]')].map(el => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })
)`;

/** Seeds through a tab, then hands back a popup with that state loaded. */
async function seedThenOpenPopup(browser, seedInTab) {
  await resetStorage(browser);
  const tab = await openTab(browser);
  await seedInTab(tab);
  await browser.send('Target.closeTarget', { targetId: tab.targetId });
  await sleep(1200);
  return openPopup(browser);
}

/**
 * Reordering works in the popup window, and the new order sticks.
 *
 * The regression this exists for: Chrome's popup emits `resize` events that
 * aren't resizes, and dnd-kit treats a resize as "cancel the drag", so every
 * drag cancelled itself a few pixels in. Only reproducible here.
 */
async function testReorder(browser) {
  let popup = await seedThenOpenPopup(browser, tab =>
    seedTasks(tab, ['Alpha task', 'Bravo task', 'Charlie task']));
  await sleep(1200);

  const rows = JSON.parse(await popup.js(SORTABLE_ROWS));
  if (rows.length < 2) return check('reorder: tasks render in the popup', false, `${rows.length} rows`);

  const before = JSON.parse(await popup.js(TASK_ORDER));
  await popup.drag(rows[0].x, rows[0].y, rows[0].x, rows[1].y + 12);
  const after = JSON.parse(await popup.settled(TASK_ORDER));

  // The exact permutation, not merely "something changed": a wrong order, or
  // rows vanishing from the list, would both pass a looser check.
  const expected = [before[1], before[0], ...before.slice(2)];
  check('reorder: dragging the first task past the second swaps exactly those two',
    JSON.stringify(after) === JSON.stringify(expected),
    `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);

  // The row is both a drag target and a click target; both must work.
  // Re-measured, because the drop reflows the list and settles with an
  // animation — clicking stale coordinates mid-transition hits nothing.
  await sleep(600);
  const settled = JSON.parse(await popup.js(SORTABLE_ROWS));
  const last = settled[settled.length - 1] ?? rows[rows.length - 1];
  await popup.mouse('mouseMoved', last.x, last.y);
  await popup.mouse('mousePressed', last.x, last.y);
  await sleep(60);
  await popup.mouse('mouseReleased', last.x, last.y);
  await sleep(1500);
  check('reorder: a plain click still opens the task',
    await popup.js(`/Task detail/.test(document.body.innerText)`));

  // Reopening proves the order was persisted, not just animated into place.
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
  await sleep(1000);
  popup = await openPopup(browser);
  await sleep(1500);
  const reopened = JSON.parse(await popup.settled(TASK_ORDER));
  check('reorder: the order survives reopening the popup',
    JSON.stringify(reopened) === JSON.stringify(expected), JSON.stringify(reopened));
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

/**
 * A broken run asks instead of silently resetting, and each option states its
 * cost — keeping going spends a skip and forfeits the badge.
 */
async function testChallengeDecision(browser) {
  const popup = await seedThenOpenPopup(browser, async tab => {
    await tab.clickButton('/Use template/');
    await sleep(4000);
    // Today left unlogged as well: a paused run's tick is locked, so it can't
    // be done today, and Today folds done habits away (out of sight here).
    await tab.js(`(${SEED_HABIT_HISTORY})(20, [0, 3], 21)`);
  });
  // Today first: the card is pinned there by default, and a broken run you can
  // only read is a dead end on the tab where you actually notice it.
  const inToday = await popup.js(`JSON.stringify({
    buttons: [...document.querySelectorAll('button')].map(b => b.innerText.replace(/\\n/g, ' / '))
      .filter(t => /Keep going|Start over/.test(t)),
    text: document.body.innerText,
  })`);
  const today = JSON.parse(inToday);
  check('challenge: Today offers the decision too',
    today.buttons.some(t => /Keep going/.test(t)) && today.buttons.some(t => /Start over/.test(t)),
    JSON.stringify(today.buttons));
  // Today's buttons are label-only, so the cost moves to a line of its own
  // rather than being dropped.
  check('challenge: Today still states what a skip costs',
    /gives up the badge/.test(today.text));

  // The habit row flags the paused run even when the card is pinned below it:
  // the card can be unpinned from Today, the row cannot.
  check('challenge: the habit row says the run is paused',
    await popup.js(`/Challenge paused/.test(document.body.innerText)`));

  // And the tick is locked until the miss is answered: logging on top of an
  // unanswered gap would let the run advance as if it weren't there.
  const clickTick = `(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === '✓');
    if (!b) return null;
    const disabled = b.disabled;
    b.click();
    return disabled;
  })()`;
  const doneBefore = await popup.js(READ_TODAY_DONE);
  const tickDisabled = await popup.js(clickTick);
  await sleep(2000);
  const doneAfter = await popup.js(READ_TODAY_DONE);
  check('challenge: a paused habit cannot be ticked from Today',
    tickDisabled === true && doneAfter === doneBefore,
    `disabled=${tickDisabled} ${doneBefore} -> ${doneAfter}`);

  await popup.clickButton("/^Habits$/");
  await sleep(2500);

  const buttons = await popup.js(`JSON.stringify(
    [...document.querySelectorAll('button')].map(b => b.innerText.replace(/\\n/g, ' / '))
      .filter(t => /Keep going|Start over/.test(t))
  )`);
  check('challenge: a missed day offers keep-going and start-over',
    /Keep going/.test(buttons) && /Start over/.test(buttons), buttons);
  check('challenge: the skip cost is stated on the button', /gives up the badge/.test(buttons));
  check('challenge: the Habits tab flags the paused habit too',
    await popup.js(`/Challenge paused/.test(document.body.innerText)`));
  const habitsTabLock = await popup.js(`(() => {
      const ticks = [...document.querySelectorAll('button')].filter(b => b.innerText.trim() === '✓');
      // A tick's row is its widest ancestor that holds no other tick.
      const rowOf = b => {
        let el = b;
        while (el.parentElement && ticks.filter(t => el.parentElement.contains(t)).length === 1) el = el.parentElement;
        return el;
      };
      const paused = ticks.filter(b => /Challenge paused/.test(rowOf(b).innerText));
      // Only the paused habit's tick: the template may have no other boolean
      // habit to compare against. The enabled side is checked once the miss is
      // answered, below.
      return paused.length > 0 && paused.every(b => b.disabled)
        || JSON.stringify(ticks.map(b => [b.disabled, rowOf(b).innerText.slice(0, 60)]));
    })()`);
  check('challenge: a paused habit cannot be ticked from the Habits tab',
    habitsTabLock === true, String(habitsTabLock));

  // Spending the skip happens last, because it resolves the run: every check
  // above needs the decision still pending. Back on Today, because pressing
  // the button there is the thing this has to prove — rendering it is not
  // the same as it working.
  await popup.clickButton("/^Today$/");
  await sleep(2000);
  const skipsBefore = await popup.js(READ_CHALLENGE_SKIPS);
  check('challenge: Today\'s keep-going button is pressable',
    await popup.clickButton('/^Keep going/') === true);
  await sleep(2500);

  const skipsAfter = await popup.js(READ_CHALLENGE_SKIPS);
  check('challenge: keeping going from Today spends a skip on the run',
    Array.isArray(skipsAfter)
      && skipsAfter.reduce((a, b) => a + b, 0) === skipsBefore.reduce((a, b) => a + b, 0) + 1,
    `${JSON.stringify(skipsBefore)} -> ${JSON.stringify(skipsAfter)}`);
  check("challenge: Today's card stops asking once the skip is spent",
    await popup.js(`!/You missed/.test(document.body.innerText)`));
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

/**
 * A paused run whose today was logged some other way (sync, import, a habit
 * clock) still shows its paused row on Today instead of folding under Done.
 */
async function testPausedChallengeStaysVisible(browser) {
  const popup = await seedThenOpenPopup(browser, async tab => {
    await tab.clickButton('/Use template/');
    await sleep(4000);
    await tab.js(`(${SEED_HABIT_HISTORY})(20, [3], 21)`);
  });
  check('challenge: a paused habit logged today stays visible on Today',
    await popup.js(`/Challenge paused/.test(document.body.innerText)`));
  // The Habits tab shows Done unfolded by default, so "visible" isn't enough:
  // the paused row must be in the pending list, above the Done toggle.
  await popup.clickButton("/^Habits$/");
  await sleep(2500);
  check('challenge: on the Habits tab the paused habit stays above Done',
    await popup.js(`(() => {
      const text = document.body.innerText;
      const paused = text.indexOf('Challenge paused');
      const done = text.search(/Done \\(\\d+\\)/);
      return paused >= 0 && (done < 0 || paused < done);
    })()`));
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

/**
 * With Challenges unpinned from Today, the habit row carries the decision.
 *
 * Its own test because spending the skip resolves the run: the pinned test
 * presses the card's button, and one run cannot answer the same miss twice.
 */
async function testChallengeDecisionFromRow(browser) {
  let popup = await seedThenOpenPopup(browser, async tab => {
    await tab.clickButton('/Use template/');
    await sleep(4000);
    // Today left unlogged as well: a paused run's tick is locked, so it can't
    // be done today, and Today folds done habits away (out of sight here).
    await tab.js(`(${SEED_HABIT_HISTORY})(20, [0, 3], 21)`);
  });

  // Unpin through the pin itself rather than by writing storage — the storage
  // key is an implementation detail and the pin is what a user presses.
  await popup.clickButton("/^Habits$/");
  await sleep(2500);
  const pinned = await popup.js(`(() => {
    const hdr = [...document.querySelectorAll('div')].find(d =>
      /^Challenges/.test(d.textContent.trim()) && d.querySelector('button'));
    const b = hdr && hdr.querySelector('button');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  check('challenge: the Challenges pin is on the Habits tab', pinned === true);

  // Reopening lands on Today; clicking "Today" there would hit the Today/History
  // sub-toggle on the Habits tab instead of the bottom nav.
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
  await sleep(1000);
  popup = await openPopup(browser);
  await sleep(2500);

  check('challenge: unpinning takes the card out of Today',
    await popup.js(`!/CHALLENGES/.test(document.body.innerText)`));
  check('challenge: the row carries the decision when the card is gone',
    await popup.js(`/Challenge paused/.test(document.body.innerText)`)
      && await popup.js(`[...document.querySelectorAll('button')].some(b => /^Keep going/.test(b.innerText.trim()))`));

  const skipsBefore = await popup.js(READ_CHALLENGE_SKIPS);
  await popup.clickButton('/^Keep going/');
  await sleep(2500);
  const skipsAfter = await popup.js(READ_CHALLENGE_SKIPS);
  check('challenge: keeping going from the habit row spends a skip',
    Array.isArray(skipsAfter)
      && skipsAfter.reduce((a, b) => a + b, 0) === skipsBefore.reduce((a, b) => a + b, 0) + 1,
    `${JSON.stringify(skipsBefore)} -> ${JSON.stringify(skipsAfter)}`);
  check('challenge: the row stops flagging once the skip is spent',
    await popup.js(`!/Challenge paused/.test(document.body.innerText)`));
  // The challenge habit's own tick, not any tick on the page: the template has
  // other boolean habits whose ticks were never locked.
  const challengeName = await popup.js(`new Promise((resolve) => {
    const req = indexedDB.open('pomodoso');
    req.onsuccess = () => {
      req.result.transaction(['habits'], 'readonly').objectStore('habits').getAll().onsuccess = (ev) => {
        const h = ev.target.result.find(x => x.challengeLengthDays);
        resolve(h ? h.name : null);
      };
    };
  })`);
  const clickChallengeTick = name => `(() => {
    const ticks = [...document.querySelectorAll('button')].filter(b => b.innerText.trim() === '✓');
    // A tick's row is its widest ancestor that holds no other tick.
    const rowOf = b => {
      let el = b;
      while (el.parentElement && ticks.filter(t => el.parentElement.contains(t)).length === 1) el = el.parentElement;
      return el;
    };
    const tick = ticks.find(b => rowOf(b).innerText.includes(${JSON.stringify(name)}));
    if (!tick) return 'no tick';
    if (tick.disabled) return 'disabled';
    tick.click();
    return 'clicked';
  })()`;
  const doneBeforeUnlock = await popup.js(READ_TODAY_DONE);
  const unlockClick = await popup.js(clickChallengeTick(String(challengeName)));
  await sleep(2000);
  const doneAfterUnlock = await popup.js(READ_TODAY_DONE);
  check('challenge: answering the miss unlocks the challenge habit\'s own tick',
    unlockClick === 'clicked' && doneAfterUnlock === !doneBeforeUnlock,
    `${challengeName}: ${unlockClick}, ${doneBeforeUnlock} -> ${doneAfterUnlock}`);
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

/**
 * A custom status is offered in the picker, stored as its base status plus its
 * id, and survives the app moving the task itself (starting the timer).
 *
 * The definition is seeded straight into the settings store: what's under
 * test is how tasks use it, and the Settings page only writes this one value.
 */
async function testCustomTaskStatus(browser) {
  let popup = await seedThenOpenPopup(browser, async tab => {
    await seedTasks(tab, ['Review me']);
    await tab.js(`new Promise((resolve) => {
      const req = indexedDB.open('pomodoso');
      req.onsuccess = () => {
        const tx = req.result.transaction(['settings'], 'readwrite');
        tx.objectStore('settings').put({ key: 'task_statuses', value: {
          hidden: [], custom: [{ id: 'st-review', label: 'In review', base: 'in_progress' }],
        } });
        tx.oncomplete = () => resolve(true);
      };
    })`);
  });
  await sleep(1500);

  const readTask = `new Promise((resolve) => {
    const req = indexedDB.open('pomodoso');
    req.onsuccess = () => {
      req.result.transaction(['tasks'], 'readonly').objectStore('tasks').getAll().onsuccess = (ev) => {
        const t = ev.target.result.find(x => x.title === 'Review me');
        resolve(t ? JSON.stringify({ status: t.status, statusId: t.statusId ?? null }) : 'missing');
      };
    };
  })`;

  // seedTasks adds to Today, which is where the popup opens.
  const opened = await popup.js(`(() => {
    // The deepest match: dnd-kit's sortable wrapper is a role=button too, and
    // a click on it never reaches the row's own handler.
    const matches = [...document.querySelectorAll('[role="button"]')].filter(x => /Review me/.test(x.innerText));
    const el = matches.find(x => !matches.some(y => y !== x && x.contains(y)));
    if (!el) return false;
    el.click();
    return true;
  })()`);
  await sleep(1200);
  check('status: the custom status is offered in the task detail',
    opened === true && await popup.clickButton('/^In review$/') === true);
  await sleep(1500);
  const picked = await popup.js(readTask);
  check('status: picking it stores its base status and its id',
    picked === JSON.stringify({ status: 'in_progress', statusId: 'st-review' }), picked);

  await popup.clickButton('/Start$/');
  await sleep(2500);
  const started = await popup.js(readTask);
  check('status: starting the timer keeps a custom status that already fits',
    started === JSON.stringify({ status: 'in_progress', statusId: 'st-review' }), started);
  await popup.clickButton('/Cancel|Stop/');
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

async function testRecurringToday(browser) {
  let popup = await seedThenOpenPopup(browser, async tab => {
    await seedTasks(tab, ['Ordinary']);
    const source = readFileSync(createRequire(import.meta.url).resolve('dexie'), 'utf8');
    await tab.js(`${source}\n;void 0`);
    await tab.js(`(async () => {
      const db = new Dexie('pomodoso');
      await db.open();
      const tasks = db.table('tasks');
      const ordinary = (await tasks.toArray()).find(t => t.title === 'Ordinary');
      const priorityIds = [];
      for (const title of ['Series A', 'Series B', 'Future']) {
        const id = crypto.randomUUID();
        priorityIds.push(id);
        const recurrence = { freq: 'daily', interval: 7, startDate: title === 'Future' ? '2099-01-01' : new Date().toLocaleDateString('en-CA'), carryOver: title === 'Series A' };
        await tasks.add({ ...ordinary, id, title, recurrence, completedDates: ['2020-01-01'] });
      }
      await db.table('taskOrders').toCollection().modify({ priorityIds });
    })()`);
  });
  await sleep(1300);
  const body = 'document.body.innerText';
  const text = await popup.js(body);
  check('recurring: legacy priorities render once outside sortable lists, future hidden',
    text.match(/Series A/g)?.length === 1 && !text.includes('Future') && JSON.parse(await popup.js(SORTABLE_ROWS)).length === 1);
  async function resolve(title, status) {
    await popup.js(`Array.from(document.querySelectorAll('section [role="button"]')).find(r => r.innerText.includes('${title}'))?.querySelector('button')?.click()`);
    await sleep(200);
    await popup.clickButton(`/^${status}$/i`);
    await sleep(450);
  }
  await resolve('Series A', 'Done');
  await resolve('Series B', 'Cancelled');
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
  await sleep(800);
  popup = await openPopup(browser);
  await sleep(1300);
  const undo = `document.querySelectorAll('button[aria-label^="Undo Series"]').length`;
  check('recurring: both resolutions survive reopening', await popup.js(undo) === 2 && /Cancelled/i.test(await popup.js(body)));
  for (const [title, left] of [['Series A', 1], ['Series B', 0]]) {
    await popup.js(`document.querySelector('button[aria-label="Undo ${title}"]')?.click()`);
    await sleep(500);
    check(`recurring: undo ${title} independently`, await popup.js(undo) === left && (await popup.js(body)).includes(title));
  }
  async function advanceDay() {
    await popup.js(`(() => {
      const Original = Date;
      window.Date = class extends Original {
        static now() { return Original.now() + 86400000; }
        constructor(...args) { super(...(args.length ? args : [Original.now() + 86400000])); }
      };
      document.dispatchEvent(new Event('visibilitychange'));
    })()`);
    await sleep(650);
  }
  await resolve('Series B', 'Cancelled');
  await advanceDay();
  const tomorrow = await popup.js(body);
  check('recurring: rollover retains only the pending carry-over', tomorrow.includes('Series A') && !tomorrow.includes('Series B'));
  await resolve('Series A', 'Done');
  check('recurring: resolving a carry-over keeps its Undo today', await popup.js(undo) === 1);
  await advanceDay();
  check('recurring: no empty block after rollover', !/recurring today|Series A|Series B/i.test(await popup.js(body)));
  await popup.clickButton('/^Tasks$/');
  await sleep(350);
  check('recurring: templates not in backlog', !/Series A|Future/.test(await popup.js(body)));
  await popup.clickButton('/^Recurring$/');
  await sleep(350);
  const templates = await popup.js(body);
  check('recurring: all templates in Recurring', ['Series A', 'Series B', 'Future'].every(t => templates.includes(t)));
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

async function testOccurrenceTimer(browser) {
  const source = readFileSync(createRequire(import.meta.url).resolve('dexie'), 'utf8');
  let popup = await seedThenOpenPopup(browser, async tab => {
    await seedTasks(tab, ['Timed series']);
    await tab.js(`${source}\n;void 0`);
    await tab.js(`(async () => {
      const db = new Dexie('pomodoso');
      await db.open();
      await db.table('settings').put({ key: 'timezone', value: 'Asia/Tokyo' });
      await db.table('tasks').toCollection().modify({
        recurrence: { freq: 'daily', time: '09:00', startDate: '2026-01-05', carryOver: true }
      });
    })()`);
  });
  // Freeze the popup calendar only. The real worker still owns the timer.
  async function clock(iso) {
    await popup.js(`(() => {
      const Original = window.realDate ??= Date;
      window.Date = class extends Original {
        constructor(...args) { super(...(args.length ? args : ['${iso}'])); }
      };
      document.dispatchEvent(new Event('visibilitychange'));
    })()`);
    await sleep(1400);
  }
  const before = '2026-01-05T23:55:00Z'; // Tuesday 08:55 Tokyo
  const after = '2026-01-06T00:05:00Z';
  const carried = `[...document.querySelectorAll('section [role="button"]')].find(row => row.innerText.includes('2026-01-05'))`;
  const play = `${carried}?.querySelector('button[title="Start now"]')?.click()`;
  const undo = `${carried}?.querySelector('button[aria-label="Undo Timed series"]')`;
  const rows = `document.querySelectorAll('section [aria-label^="Change status:"]').length`;
  await clock(before);
  await popup.js(`${source}\n;void 0`);
  await popup.js(play);
  await sleep(300);
  await popup.clickButton('/Log time only/');
  await sleep(750);
  // Simulate a mobile pull through Dexie, bypassing the detail's local save.
  check('recurring: stopwatch is bound before the pull', await popup.js(`(async () => {
    const db = new Dexie('pomodoso');
    await db.open();
    const table = db.table('tasks');
    const task = (await table.toArray()).find(t => t.title === 'Timed series');
    window.readSeries = () => table.get(task.id);
    window.restoreSeries = () => table.update(task.id, { recurrence: task.recurrence, status: 'todo' });
    const { timerOccurrence } = await chrome.storage.local.get('timerOccurrence');
    await table.update(task.id, { recurrence: undefined, completedDates: [], syncedAt: new Date().toISOString() });
    return timerOccurrence?.occurrence === '2026-01-05';
  })()`));
  await sleep(650);
  check('recurring: synced removal clears the local date without stopping the timer', await popup.js(`(async () => {
    const { timerState, timerOccurrence } = await chrome.storage.local.get(['timerState', 'timerOccurrence']);
    return !timerOccurrence && timerState.taskId === (await window.readSeries()).id;
  })()`));
  await popup.clickButton('/✓ Done/');
  await sleep(650);
  check('recurring: stopwatch Done after synced removal completes the ordinary task', await popup.js(`(async () => {
    const task = await window.readSeries();
    return !task.recurrence && task.status === 'done' && !task.completedDates.length;
  })()`));
  await popup.js('window.restoreSeries()');
  await sleep(550);
  await popup.js(play);
  await sleep(300);
  await popup.clickButton('/Log time only/');
  await sleep(750);
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
  await sleep(800);
  popup = await openPopup(browser);
  await clock(after);
  check('recurring: only Monday tracks after reopening across 09:00', await popup.js(`${rows} === 2 && document.querySelectorAll('button[title^="Mark done"]').length === 1 && !!${carried}?.querySelector('button[title^="Mark done"]')`));
  await popup.clickButton('/✓ Done/');
  await sleep(700);
  check('recurring: stopwatch Done resolves Monday, leaves Tuesday pending', await popup.js(`!!${undo} && ${rows} === 1`));
  await popup.js(`${undo}?.click()`);
  await sleep(500);
  await popup.js(`${carried}?.click()`);
  await sleep(450);
  check('recurring: detail identifies Monday, not the other pending occurrence', await popup.js(`/Status · 2026-01-05/i.test(document.body.innerText)`));
  await popup.clickButton('/^Cancelled$/');
  await sleep(400);
  await popup.clickButton('/^←$/');
  await sleep(600);
  check('recurring: detail cancels exactly Monday', await popup.js(`!!${undo} && ${rows} === 1`));
  await popup.js(`${undo}?.click()`);
  await clock(before);
  await popup.clickButton('/start without a task/i');
  await sleep(500);
  await popup.js(play);
  await clock(after);
  await popup.clickButton('/Task…/');
  await sleep(250);
  await popup.clickButton('/✓ Done/');
  await sleep(650);
  check('recurring: Pomodoro attach and global Done resolve Monday only', await popup.js(`!!${undo} && ${rows} === 1`));
  await popup.js(`${undo}?.click()`);
  await sleep(450);
  await popup.js(play);
  await sleep(650);
  await popup.js(`${carried}?.click()`);
  await sleep(400);
  await popup.clickButton('/^Remove$/');
  await sleep(500);
  await popup.clickButton('/^Cancelled$/');
  await sleep(500);
  await popup.js(`${source}\n;void 0`);
  check('recurring: removing the rule clears the segment date and enables ordinary status without reopening', await popup.js(`(async () => {
    const db = new Dexie('pomodoso');
    await db.open();
    const task = (await db.table('tasks').toArray()).find(t => t.title === 'Timed series');
    const { timerState, timerOccurrence } = await chrome.storage.local.get(['timerState', 'timerOccurrence']);
    return !task.recurrence && task.status === 'cancelled' && timerState.taskId === task.id && !timerOccurrence;
  })()`));
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

async function testSyncedTaskId(browser) {
  const popup = await seedThenOpenPopup(browser, tab => seedTasks(tab, ['Synced ticket task']));
  async function waitFor(condition) {
    const deadline = Date.now() + 6000;
    do {
      if (await popup.js(condition)) return true;
      await sleep(100);
    } while (Date.now() < deadline);
    return false;
  }
  if (!await waitFor(`document.body.innerText.includes('Synced ticket task')`)) {
    throw new Error('Synced ticket task did not render');
  }
  await popup.js(`(() => {
    const rows = [...document.querySelectorAll('[role="button"]')].filter(el => el.innerText.includes('Synced ticket task'));
    rows.find(el => !rows.some(other => other !== el && el.contains(other)))?.click();
  })()`);
  const input = `document.querySelector('input[placeholder="e.g. INT-455"]')`;
  if (!await waitFor(`document.body.innerText.includes('Task detail') && !(${input})`)) {
    check('task ID: opens the detail without a Task ID', false);
    await browser.send('Target.closeTarget', { targetId: popup.targetId });
    return;
  }

  // Apply the same Dexie writes an incoming sync would make. Raw IndexedDB
  // writes would not notify the live query in the already-open detail.
  const dexieSource = readFileSync(createRequire(import.meta.url).resolve('dexie'), 'utf8');
  await popup.js(`${dexieSource}\n;void 0`);
  await popup.js(`(async () => {
    const db = new Dexie('pomodoso');
    await db.open();
    const table = db.table('tasks');
    const { id } = (await table.toArray()).find(t => t.title === 'Synced ticket task');
    window.readTicket = async () => {
      const { ticketId, updatedAt } = await table.get(id);
      return JSON.stringify({ ticketId, updatedAt });
    };
    window.pullTicket = async (ticketId, withTimeLog = false) => {
      const updatedAt = new Date().toISOString();
      const timeLogs = [{ id: crypto.randomUUID(), startedAt: updatedAt, durationSeconds: 60, mode: 'stopwatch' }];
      await table.update(id, { ticketId, updatedAt, syncedAt: updatedAt, ...(withTimeLog ? { timeLogs } : {}) });
      return window.readTicket();
    };
  })()`);
  const assigned = await popup.js(`pullTicket('EMP-3543')`);
  check('task ID: assignment appears in the already-open detail',
    await waitFor(`${input}?.value === 'EMP-3543'`));
  await popup.js(`(() => { const field = ${input}; field?.focus(); field?.blur(); })()`);
  check('task ID: focus/blur does not rewrite the synced assignment',
    await popup.settled(`readTicket()`) === assigned);

  await popup.js(`${input}?.focus()`);
  const cleared = await popup.js(`pullTicket(null)`);
  check('task ID: clearing removes the field without closing the detail',
    await waitFor(`!(${input}) && document.body.innerText.includes('Add task ID')`));
  await popup.clickButton('/Add task ID/i');
  if (!await waitFor(`${input}?.value === ''`)) throw new Error('Blank Task ID input did not render');
  await popup.js(`(() => { const field = ${input}; field.focus(); field.blur(); })()`);
  check('task ID: focus/blur does not write after a synced clear',
    await popup.settled(`readTicket()`) === cleared);

  await popup.js(`pullTicket('EMP-3544')`);
  if (!await waitFor(`${input}?.value === 'EMP-3544'`)) throw new Error('Draft starting value did not render');
  await popup.js(`(() => { const field = ${input}; field.focus(); field.select(); })()`);
  await popup.call('Input.insertText', { text: ' LOCAL-42 ' });
  if (!await waitFor(`${input}?.value === ' LOCAL-42 '`)) throw new Error('Local Task ID draft did not render');
  // Session history appears from the same live row, proving the detail has
  // rendered the pull before we check that it kept the draft.
  await popup.js(`pullTicket('EMP-3545', true)`);
  if (!await waitFor(`/session history/i.test(document.body.innerText)`)) throw new Error('Draft sync did not render');
  check('task ID: another sync does not replace a genuine draft',
    await popup.settled(`${input}?.value`) === ' LOCAL-42 ');
  await popup.js(`${input}.blur()`);
  check('task ID: blur commits the genuine draft',
    await waitFor(`readTicket().then(row => JSON.parse(row).ticketId === 'LOCAL-42')`));
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

/**
 * A run completed by history alone records its completion and awards the medal.
 *
 * The regression this exists for: completion used to be recomputed from the
 * live streak, so finishing and then resting one day revoked the trophy; and
 * later, a run completed without a fresh toggle recorded nothing at all and
 * lost the medal on "Go again".
 */
async function testCompletionAndAward(browser) {
  const popup = await seedThenOpenPopup(browser, async tab => {
    await tab.clickButton('/Use template/');
    await sleep(4000);
    await tab.js(`(${SEED_HABIT_HISTORY})(20, [], 21)`);
  });
  await popup.clickButton("/^Habits$/");
  await sleep(2500);

  const completed = await popup.js(READ_CHALLENGE_COMPLETION);
  check('challenge: a run complete from history records its completion',
    Array.isArray(completed) && completed.some(Boolean), JSON.stringify(completed));

  const kinds = await popup.js(READ_ACHIEVEMENTS);
  check('achievements: a clean 21-day run awards a medal',
    Array.isArray(kinds) && kinds.includes('challenge_21'), JSON.stringify(kinds));

  check('achievements: the medal is shown with its tier',
    /Bronze/.test(await popup.js(`document.body.innerText`)));
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

/**
 * A challenge created in the app records the day its run began.
 *
 * The regression this exists for shipped in 1.3.7 and was total: nothing wrote
 * `challengeStartedAt`, and the read path defaulted it to *today*. The default
 * looked reasonable and was fatal — recomputed against a new today tomorrow, so
 * the run restarted every day and the card sat on "Day 1 of 21" forever. It
 * survived because every run anyone had tested was backfilled by the migration
 * and so already had a start date; only challenges created after upgrading were
 * broken, which is exactly the set nobody had.
 */
async function testChallengeStartIsPersisted(browser) {
  const popup = await seedThenOpenPopup(browser, async tab => {
    await tab.clickButton('/Start empty/');
    await sleep(2500);
  });
  await popup.clickButton("/^Habits$/");
  await sleep(1800);
  await createChallengeHabit(popup, 'Persisted run');

  const starts = await popup.js(READ_CHALLENGE_STARTS);
  check('challenge: a new run records its start date instead of defaulting to today',
    Array.isArray(starts) && starts.length === 1 && starts[0] !== 'UNDEFINED',
    JSON.stringify(starts));
  await browser.send('Target.closeTarget', { targetId: popup.targetId });
}

/**
 * A backup carries the challenge run and the medals it earned, and restoring
 * one brings them back.
 *
 * CLAUDE.md spells out that a new table has to be added to backup.ts in three
 * separate places, and that missing one breaks import/export silently. That is
 * a rule no type checks and no unit test can enforce, so it gets checked by
 * actually exporting and re-importing through the buttons a user would press.
 *
 * Challenge state is the other half: it rides on the habit row rather than in
 * a table of its own, so it is invisible to a table-level review and is
 * exactly what a partial write drops.
 */
async function testBackupRoundTrip(browser) {
  const popup = await seedThenOpenPopup(browser, async tab => {
    await tab.clickButton('/Use template/');
    await sleep(4000);
    await tab.js(`(${SEED_HABIT_HISTORY})(20, [], 21)`);
  });
  // Visiting Habits is what records the completion and mints the medal.
  await popup.clickButton("/^Habits$/");
  await sleep(2500);

  const before = await popup.js(READ_PERSISTED_SHAPE);
  const parsedBefore = JSON.parse(before);
  check('backup: the fixture really produced a run and a medal',
    parsedBefore.challenges?.length > 0 && parsedBefore.achievements?.length > 0,
    before);

  await openBackupPage(popup);
  const json = await popup.js(EXPORT_VIA_UI);
  let envelope;
  try {
    envelope = JSON.parse(json);
  } catch {
    return check('backup: Export produces a readable backup', false, String(json).slice(0, 120));
  }
  // Guards the ordering bug Greptile caught: the click stub used to be restored
  // inside the createObjectURL hook, which runs *before* the anchor is clicked,
  // so the real download fired on every run.
  check('backup: exporting never starts a real download',
    (await popup.js(`window.__exportClickWasStubbed === true`)) === true);

  check('backup: the export carries achievements as their own table',
    Array.isArray(envelope.data?.achievements) && envelope.data.achievements.length > 0,
    `tables: ${Object.keys(envelope.data ?? {}).join(', ')}`);

  const exportedHabit = (envelope.data?.habits ?? []).find(h => h.challengeLengthDays);
  check('backup: the export carries the challenge run on the habit',
    Boolean(exportedHabit?.challengeStartedAt && exportedHabit?.challengeCompletedAt),
    JSON.stringify({
      startedAt: exportedHabit?.challengeStartedAt ?? null,
      completedAt: exportedHabit?.challengeCompletedAt ?? null,
    }));

  // Import it back over a wiped profile — the restore path a user takes after
  // reinstalling, and the one where a missing table shows up as lost data.
  const dir = mkdtempSync(join(tmpdir(), 'pomodoso-backup-'));
  const file = join(dir, 'backup.json');
  writeFileSync(file, json);
  try {
    await browser.send('Target.closeTarget', { targetId: popup.targetId });
    await sleep(800);

    const fresh = await seedThenOpenPopup(browser, async tab => {
      await tab.clickButton('/Start empty/');
      await sleep(2500);
    });
    await openBackupPage(fresh);
    await fresh.setFileInput('#import-file', file);
    await sleep(1500);
    const confirmed = await fresh.clickButton('/Replace all data/');
    check('backup: choosing a file offers the replace-everything confirmation', confirmed === true);
    // importDb reloads the popup on success.
    await sleep(4000);

    const after = await fresh.js(READ_PERSISTED_SHAPE);
    check('backup: the run and its medal survive an export/import round trip',
      after === before, after === before ? '' : `${before}\n     vs ${after}`);
    await browser.send('Target.closeTarget', { targetId: fresh.targetId });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testDeleteTimeEntry(browser) {
  const entryId = '9717abb6-de10-4074-804e-f38c20591510';
  const projectId = '7d3bfe02-ac30-4c12-8f56-eb80dd27bae5';
  const links = [{ url: 'https://example.com/forms/intake?draft=1#fields', label: 'Intake form' }];
  const popup = await seedThenOpenPopup(browser, async tab => {
    await seedTasks(tab, ['Logged task']);
    await tab.js(`new Promise(resolve => {
      const req = indexedDB.open('pomodoso');
      req.onsuccess = () => {
        const tx = req.result.transaction(['tasks', 'projects'], 'readwrite');
        const store = tx.objectStore('tasks');
        const q = store.getAll();
        q.onsuccess = () => {
          const task = q.result.find(t => t.title === 'Logged task');
          const ts = new Date().toISOString();
          tx.objectStore('projects').put({ id: '${projectId}', workspaceId: task.workspaceId, name: 'Intake project', color: '#6366f1', createdAt: ts, updatedAt: ts, deletedAt: null });
          const occurrence = '2026-01-05';
          const resolutionDay = { date: '2026-01-06', entries: [{ occurrence, status: 'cancelled' }] };
          store.put({ ...task, id: crypto.randomUUID(), title: 'Archived series', completedDates: [occurrence], recurrence: { freq: 'daily', startDate: occurrence, endDate: occurrence, resolutionDay } });
          store.put({ ...task, projectId: '${projectId}', links: ${JSON.stringify(links)}, timeLogs: [{ id: '${entryId}', startedAt: ts, durationSeconds: 300, mode: 'stopwatch' }] });
        };
        tx.oncomplete = () => resolve(true);
      };
    })`);
  });
  await sleep(1200);
  const opened = await popup.js(`(() => {
    const matches = [...document.querySelectorAll('[role="button"]')].filter(x => /Logged task/.test(x.innerText));
    const row = matches.find(x => !matches.some(y => x !== y && x.contains(y)));
    row?.click();
    return !!row;
  })()`);
  const expanded = opened && await popup.clickButton('/Session history/i');
  const asked = expanded && await popup.js(`(() => {
    const button = document.querySelector('button[title="Delete time entry"]');
    button?.click();
    return !!button;
  })()`);
  check('time: deleting an entry requires confirmation', asked && await popup.clickButton('/^Confirm delete$/'));
  await sleep(800);
  const body = await popup.js('document.body.innerText');
  const hidden = /Log time/i.test(body) && !/Session history/i.test(body);
  check('time: the removed entry is no longer visible', hidden, hidden ? '' : body);
  await popup.clickButton('/^←$/');
  await sleep(500);
  await openBackupPage(popup);
  const json = await popup.js(EXPORT_VIA_UI);
  const task = JSON.parse(json).data.tasks.find(t => t.title === 'Logged task');
  check('time: export retains a tombstone without a visible entry or sync metadata',
    task?.timeLogs?.length === 0 && task.deletedTimeLogs?.length === 1 &&
    task.deletedTimeLogs[0].id === entryId && Boolean(task.deletedTimeLogs[0].deletedAt) &&
    !('syncedAt' in task.deletedTimeLogs[0]));
  check('backup: export carries the task’s project assignment and reference links',
    task?.projectId === projectId && JSON.stringify(task.links) === JSON.stringify(links));
  const dir = mkdtempSync(join(tmpdir(), 'pomodoso-time-backup-'));
  try {
    const file = join(dir, 'backup.json');
    writeFileSync(file, json);
    await browser.send('Target.closeTarget', { targetId: popup.targetId });
    const fresh = await seedThenOpenPopup(browser, async tab => {
      await tab.clickButton('/Start empty/');
      await sleep(2500);
    });
    await openBackupPage(fresh);
    await fresh.setFileInput('#import-file', file);
    await sleep(1500);
    const confirmed = await fresh.clickButton('/Replace all data/');
    await sleep(4000);
    await openBackupPage(fresh);
    const restoredData = JSON.parse(await fresh.js(EXPORT_VIA_UI)).data;
    const restored = restoredData.tasks.find(t => t.title === 'Logged task');
    const series = restoredData.tasks.find(t => t.title === 'Archived series');
    check('backup: carry-over occurrence, resolution day and status survive restore', confirmed &&
      series?.completedDates?.[0] === '2026-01-05' && series.recurrence?.resolutionDay?.date === '2026-01-06' &&
      series.recurrence.resolutionDay.entries[0].status === 'cancelled');
    check('time: restoring into a fresh browser preserves the deletion', confirmed &&
      JSON.stringify(restored?.deletedTimeLogs) === JSON.stringify(task?.deletedTimeLogs) && restored?.timeLogs?.length === 0);
    check('backup: restoring into a fresh browser preserves the project assignment and reference links', confirmed &&
      restored?.projectId === projectId && restoredData.projects.some(p => p.id === projectId) &&
      JSON.stringify(restored.links) === JSON.stringify(links));
    await browser.send('Target.closeTarget', { targetId: fresh.targetId });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Runs a test, retrying once if the popup was closed out from under it.
 *
 * Narrow on purpose: only PopupClosedError retries, and only once. A failed
 * assertion is a result and never retried — a suite that reruns until it likes
 * the answer reports nothing. This covers the one failure that is genuinely
 * about the machine rather than the code: a popup closes as soon as anything
 * takes focus away from Chrome.
 */
async function run(test, browser) {
  const mark = results.length;
  try {
    await test(browser);
  } catch (err) {
    if (!(err instanceof PopupClosedError)) throw err;
    console.log(`  ..  ${test.name}: ${err.message}; retrying once`);
    // Discard whatever the abandoned attempt managed to record. It may have
    // got through some of its checks before the popup went, and keeping those
    // would report the same check twice.
    results.length = mark;
    await test(browser);
  }
}

const browser = await launch(EXTENSION_DIR);
try {
  await run(testDraftProject, browser);
  await run(testDraftPlacement, browser);
  await run(testRecurringToday, browser);
  await run(testOccurrenceTimer, browser);
  await run(testSyncedTaskId, browser);
  await run(testReorder, browser);
  await run(testChallengeDecision, browser);
  await run(testChallengeDecisionFromRow, browser);
  await run(testPausedChallengeStaysVisible, browser);
  await run(testCustomTaskStatus, browser);
  await run(testCompletionAndAward, browser);
  await run(testChallengeStartIsPersisted, browser);
  await run(testBackupRoundTrip, browser);
  await run(testDeleteTimeEntry, browser);
} finally {
  browser.close();
}

const failed = results.filter(r => !r.passed);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
