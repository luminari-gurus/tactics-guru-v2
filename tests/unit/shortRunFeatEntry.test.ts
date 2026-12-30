import { classGearCatalog } from '../../src/content/items';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { RunItemSession } from '../../src/app/RunItemSession';
import { transitionRun } from '../../src/domain/run';
import { createRewardOffer } from '../../src/domain/rewards';
import type { BattleDialogs } from '../../src/ui/dialogs';
import { readShortRunFeatEntry, type ShortRunFeatEntryPort } from '../../src/ui/featPickerEntry';
import type { FeatPickerOffer } from '../../src/ui/featPickerState';
import { mountRunItems } from '../../src/ui/runItems';
import { activeSnapshot, itemBoundary, preparedSnapshot, rewardSnapshot, runContext } from '../helpers/runItemFixtures';

function secondReward() {
  const before = preparedSnapshot().items;
  const {itemRevision: _, ...boundary} = itemBoundary(before);
  const win = transitionRun(before.run,{...boundary,type:'completeBattle',outcome:'victory',party:before.run.party},
    runContext.definition,runContext.catalog);
  assert(win.ok);
  return {items:{...before,run:win.state,offer:createRewardOffer(win.state,runContext.items)},activeBattle:null,battlefield:null};
}

const reward = secondReward();
const scope = {mode:'short-run',runId:reward.items.run.id,revision:9} as const;
const offer: FeatPickerOffer = {...scope,heroId:'fighter',heroLabel:'Fighter',tier:2,remaining:1,
  cards:[{id:'second-wind',tier:2,label:'Second Wind',effect:'Recover HP',kind:'Active',timing:'On your turn'}]};
function fixture() {
  const resting = {mode:scope.mode,runId:scope.runId,seed:reward.items.run.seed,encounterIndex:1,phase:'reward',revision:scope.revision} as const;
  const readBoundary = vi.fn<ShortRunFeatEntryPort['readBoundary']>(()=>resting);
  const read = vi.fn<ShortRunFeatEntryPort['read']>(()=>({...scope,kind:'opt-in-local-feats',phase:'reward',offers:[offer]}));
  return {resting,port:{readBoundary,read,open:vi.fn<ShortRunFeatEntryPort['open']>()}};
}
it('requires two victories, a resting view, and an independent matching tagged revision',()=>{
  const {port,resting}=fixture();
  expect(readShortRunFeatEntry(undefined,reward)).toBeNull();
  for (const snapshot of [preparedSnapshot(),rewardSnapshot(),{...reward,activeBattle:activeSnapshot().activeBattle}])
    expect(readShortRunFeatEntry(port,snapshot)).toBeNull();
  expect(port.readBoundary).not.toHaveBeenCalled();
  expect(readShortRunFeatEntry(port,reward)?.pending).toBe(1);
  expect(reward.items.run.revision).not.toBe(scope.revision); // reducer boundary is not save revision
  for (const invalid of [{...resting,runId:'other'},{...resting,seed:9},{...resting,encounterIndex:0},
    {...resting,phase:'preparation'} as const,{...resting,revision:0},{...resting,revision:8},null]) {
    port.readBoundary.mockReturnValue(invalid);
    expect(readShortRunFeatEntry(port,reward)).toBeNull();
  }
  port.readBoundary.mockImplementation(()=>{throw Error('unavailable')});
  expect(readShortRunFeatEntry(port,reward)).toBeNull();
});

// Minimal tree for the actual mount. Only element creation, button events and
// late focus-target lookup are needed; the browser-specific focus cycle isn't simulated.
class NodeStub extends EventTarget {
  constructor(readonly tag:string) {super();}
  textContent=''; id=''; disabled=false; readonly children:NodeStub[]=[];
  readonly classList={add:vi.fn(),remove:vi.fn()};
  readonly focus=vi.fn();
  ariaLabel='';
  setAttribute(name:string,value:string) {if(name==='aria-label')this.ariaLabel=value;}
  append(...nodes:NodeStub[]) {this.children.push(...nodes);}
  replaceChildren(...nodes:NodeStub[]) {this.children.splice(0,this.children.length,...nodes);}
  get options() { return this.children; }
  *tree():Generator<NodeStub> {yield this; for (const c of this.children) yield* c.tree();}
  querySelector(selector:string) {
    return [...this.tree()].find(n=>{
      if (selector.startsWith('button:not(:disabled)'))
        return n.tag==='button' && !n.disabled && (!selector.endsWith(':not(#short-run-feat-entry)') || n.id!=='short-run-feat-entry');
      return selector==='#'+n.id || selector===n.tag;
    })??null;
  }
}
afterEach(()=>vi.unstubAllGlobals());
it('keeps loot independent and reopens the current hero from Party before the third encounter',()=>{
  vi.stubGlobal('document',Object.assign(new EventTarget(),{createElement:(tag:string)=>new NodeStub(tag)}));
  const root=new NodeStub('div'), {port,resting}=fixture();
  const session=new RunItemSession(reward,runContext,null);
  const dialogs={element:new NodeStub('dialog'),showChoices:vi.fn<BattleDialogs['showChoices']>(),close:vi.fn()};
  const launch=()=>root.querySelector('#short-run-feat-entry');
  const label=(s:string)=>[...root.tree()].find(n=>n.textContent.startsWith(s));
  const sections=()=>root.children.filter(node=>node.tag==='section').map(node=>node.ariaLabel);
  const mount=(entry?:ShortRunFeatEntryPort)=>mountRunItems(root as unknown as HTMLElement,session,dialogs as unknown as BattleDialogs,entry);
  const withoutPort=mount();
  expect(sections()).toEqual(['Party','Rewards','Owned items']);
  expect(label('Encounter 2 of 3 · Woodland Crossing · Reward choice')).toBeDefined();
  expect(launch()).toBeNull();
  expect(label('Claim ')).toBeDefined();
  withoutPort();
  const unmount=mount(port);
  expect(label('Choose one reward')).toBeDefined();
  expect(label('Fighter:')?.textContent).toContain('1 pending feat pick');
  expect(label('Mage:')?.textContent).not.toContain('pending feat pick');
  launch()!.dispatchEvent(new Event('click'));
  const choice=dialogs.showChoices.mock.lastCall!; expect(choice[0]).toBe('Choose feats');
  choice[2].find(c=>c.id==='feat-entry-close')!.run();
  expect(session.snapshot.items.offer).toEqual(reward.items.offer);
  expect(port.open).not.toHaveBeenCalled();

  // Ordinary loot confirmation is not hijacked and still advances to preparation.
  const claim=[...root.tree()].find(n=>n.tag==='button'&&n.textContent.startsWith('Claim '))!;
  claim.dispatchEvent(new Event('click'));
  expect(dialogs.showChoices.mock.lastCall?.[0]).toBe('Review item choice');
  dialogs.showChoices.mock.lastCall![2].find(c=>c.id==='item-cancel')!.run();
  expect(claim.focus).toHaveBeenCalledOnce();
  expect(launch()!.focus).not.toHaveBeenCalled();
  const prep={...resting,phase:'preparation',encounterIndex:2,revision:10} as const;
  port.readBoundary.mockReturnValue(prep);
  port.read.mockReturnValue({...scope,revision:10,kind:'opt-in-local-feats',phase:'preparation',offers:[{...offer,revision:10}]});
  dialogs.showChoices.mock.lastCall![2][0].run();
  expect(session.snapshot.items.run).toMatchObject({phase:'battle',encounterIndex:2});
  expect(sections()).toEqual(['Party','Owned items']);
  expect(label('Encounter 3 of 3 · Ruined Approach · Prepare party')).toBeDefined();
  expect(label('Party items')).toBeDefined();
  launch()!.dispatchEvent(new Event('click'));
  const reopened=dialogs.showChoices.mock.lastCall!;
  reopened[2][0].run();
  expect(port.open.mock.lastCall?.[0]).toEqual({...offer,revision:10});
  const refocus=port.open.mock.lastCall![1];
  expect(refocus()).toBe(launch());
  port.read.mockReturnValue(null);
  reopened[2][0].run();
  expect(port.open).toHaveBeenCalledTimes(1);
  expect(dialogs.showChoices.mock.lastCall?.[0]).toBe('Feat picks unavailable');
  session.onChange?.();
  expect(launch()).toBeNull();
  expect(refocus()).toBe(root.querySelector('h1'));
  unmount();
});

it('labels worn items by slot when the run catalog supports more than charms', () => {
  vi.stubGlobal('document',Object.assign(new EventTarget(),{createElement:(tag:string)=>new NodeStub(tag)}));
  const root = new NodeStub('div'), snapshot = rewardSnapshot();
  const blade = 'item:training_blade', charm = 'item:warding_charm';
  const items = { [blade]: classGearCatalog[blade], [charm]: classGearCatalog[charm] };
  const offer = createRewardOffer(snapshot.items.run, items)!;
  const session = new RunItemSession({ ...snapshot, items: { ...snapshot.items, offer } }, { ...runContext, items }, null);
  const dialogs = { element:new NodeStub('dialog'), showChoices:vi.fn<BattleDialogs['showChoices']>(), close:vi.fn() };
  const unmount = mountRunItems(root as unknown as HTMLElement, session, dialogs as unknown as BattleDialogs);
  for (const label of ['Claim Training Blade', 'Equip Training Blade']) {
    const button = [...root.tree()].find(n => n.tag === 'button' && n.textContent === label)!;
    expect(button.disabled).toBe(false);
    button.dispatchEvent(new Event('click'));
    dialogs.showChoices.mock.lastCall![2].find(c => c.id === 'item-confirm')!.run();
  }
  const fighter = [...root.tree()].find(n => n.textContent.startsWith('Fighter:'))!;
  expect(fighter.textContent).toContain('Weapon: Training Blade · Charm: none');
  unmount();
  session.dispose();
});
