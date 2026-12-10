import { describe, expect, it, vi } from 'vitest';
import { featPickerArrowTarget, featPickerFocusCycle } from '../../src/ui/featPicker';
import { createFeatPickerState, type FeatPickerOffer, type FeatPickerPort } from '../../src/ui/featPickerState';

const guard = { mode:'local-dungeon',runId:'preview',revision:19,heroId:'fighter',earnedTier:2,candidateId:'second-wind' } as const;
const offer:FeatPickerOffer={
  mode:guard.mode,runId:guard.runId,revision:guard.revision,heroId:guard.heroId,heroLabel:'Fighter',tier:2,remaining:1,
  cards:[
    {id:'second-wind',label:'Second Wind',tier:2,effect:'Recover HP.',kind:'Active',timing:'On your turn',targeting:'Self',limits:'Once per battle'},
    {id:'taunt',label:'Taunt',tier:2,effect:'Draw attention.',kind:'Active',timing:'On your turn'},
  ],
};
function fixture(port: Partial<FeatPickerPort> = {}, initial: FeatPickerOffer | null = offer) {
  const confirm = vi.fn<FeatPickerPort['confirm']>(port.confirm ?? (async()=> 'saved'));
  const read = vi.fn<FeatPickerPort['read']>(port.read ?? (async()=>null));
  const render = vi.fn<Parameters<typeof createFeatPickerState>[2]>();
  const picker = createFeatPickerState(initial,{confirm,read},render);
  const latest=()=>render.mock.lastCall?.[0];
  picker.redraw();
  return {picker,confirm,read,render,latest};
}

describe('feat picker controller',()=>{
  it('starts unselected; preview, invalid choice and deferring never save',async()=>{
    const f=fixture();
    expect(f.latest()?.draft).toBeNull();
    await f.picker.confirm();
    f.picker.pick('not-present');
    expect(f.latest()?.draft).toBeNull();
    f.picker.pick('second-wind');
    expect(f.latest()?.draft).toBe('second-wind');
    expect(f.picker.canDismiss()).toBe(true);
    f.picker.close();
    await f.picker.confirm();
    expect(f.confirm).not.toHaveBeenCalled();
    expect(fixture().latest()?.draft).toBeNull();
  });

  it('waits for durable acceptance and does not confirm twice or auto-pick the next tier',async()=>{
    let complete!: (value:'saved')=>void;
    const f=fixture({
      confirm:()=>new Promise(resolve=>{complete=resolve;}),
      read:async()=>({...offer,revision:20,tier:4}),
    });
    f.picker.pick('second-wind');
    const save=f.picker.confirm();
    expect(f.latest()).toMatchObject({phase:'saving',draft:'second-wind'});
    expect(f.picker.canDismiss()).toBe(false);
    f.picker.pick('taunt');
    await f.picker.confirm();
    expect(f.latest()?.message).not.toContain('Learned');
    expect(f.confirm).toHaveBeenCalledExactlyOnceWith(guard);
    complete('saved');
    await save;
    expect(f.latest()).toMatchObject({phase:'ready',offer:{revision:20,tier:4},draft:null,message:'Learned Second Wind.'});
    expect(f.picker.canDismiss()).toBe(true);
  });

  it('blocks another confirm if a post-save projection lags the accepted write',async()=>{
    const read=vi.fn<FeatPickerPort['read']>().mockResolvedValueOnce(offer).mockResolvedValueOnce(offer).mockResolvedValueOnce(null);
    const f=fixture({read});
    f.picker.pick('second-wind');
    await f.picker.confirm();
    expect(f.latest()).toMatchObject({phase:'unverified',draft:null});
    f.picker.pick('taunt');
    await f.picker.confirm();
    expect(f.confirm).toHaveBeenCalledTimes(1);
    await f.picker.check();
    expect(f.latest()?.phase).toBe('unverified');
    await f.picker.check();
    expect(f.latest()).toMatchObject({phase:'ready',offer:null});
  });

  it('keeps the durable receipt and rejects a spent tier even when the returned revision advanced',async()=>{
    const read=vi.fn<FeatPickerPort['read']>().mockRejectedValueOnce(Error('offline'))
      .mockResolvedValueOnce({...offer,revision:20})
      .mockResolvedValueOnce({...offer,revision:21,tier:4});
    const f=fixture({read});
    f.picker.pick('second-wind');
    await f.picker.confirm();
    expect(f.latest()).toMatchObject({phase:'unverified',draft:null,message:expect.stringContaining('Learned Second Wind.')});
    await f.picker.check();
    expect(f.latest()).toMatchObject({phase:'unverified',draft:null,message:expect.stringContaining('Learned Second Wind.')});
    f.picker.pick('taunt');
    await f.picker.confirm();
    expect(f.confirm).toHaveBeenCalledTimes(1);
    await f.picker.check();
    expect(f.latest()).toMatchObject({phase:'ready',offer:{revision:21,tier:4},draft:null,message:'Learned Second Wind.'});
  });

  it('keeps a refused choice for an explicit retry',async()=>{
    const f=fixture({confirm:async()=> 'refused'});
    f.picker.pick('second-wind');
    await f.picker.confirm();
    expect(f.latest()).toMatchObject({phase:'ready',draft:'second-wind'});
    expect(f.latest()?.message).not.toContain('Learned');
    expect(f.read).not.toHaveBeenCalled();
    await f.picker.confirm();
    expect(f.confirm).toHaveBeenCalledTimes(2);
  });

  it('refreshes stale state without auto-submitting a still-legal draft',async()=>{
    const f=fixture({confirm:async()=> 'stale',read:async()=>({...offer,revision:20})});
    f.picker.pick('second-wind');
    await f.picker.confirm();
    expect(f.latest()).toMatchObject({phase:'ready',draft:'second-wind',offer:{revision:20}});
    expect(f.confirm).toHaveBeenCalledTimes(1);
    await f.picker.confirm();
    expect(f.confirm).toHaveBeenLastCalledWith({...guard,revision:20});
  });

  it.each([null,{...offer,runId:'another-run'},{...offer,heroId:'mage' as const},
    {...offer,tier:4},{...offer,cards:offer.cards.slice(1)}])('drops the stale draft for a different entitlement',async updated=>{
    const f=fixture({confirm:async()=> 'stale',read:async()=>updated});
    f.picker.pick('second-wind');
    await f.picker.confirm();
    expect(f.latest()?.draft).toBeNull();
    await f.picker.confirm();
    expect(f.confirm).toHaveBeenCalledTimes(1);
  });

  it('requires a successful reread after uncertainty without announcing that it learned something',async()=>{
    const read=vi.fn<FeatPickerPort['read']>().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(null);
    const f=fixture({confirm:async()=> 'uncertain',read});
    f.picker.pick('second-wind');
    await f.picker.confirm();
    expect(f.latest()).toMatchObject({phase:'unverified',draft:'second-wind'});
    await f.picker.confirm();
    expect(f.confirm).toHaveBeenCalledTimes(1);
    await f.picker.check();
    expect(f.latest()?.phase).toBe('unverified');
    await f.picker.check();
    expect(f.latest()).toMatchObject({phase:'ready',draft:null,offer:null});
    expect(f.render.mock.calls.every(([state])=>!state.message.includes('Learned'))).toBe(true);
    expect(f.confirm).toHaveBeenCalledTimes(1);
  });
});

describe('picker-only radio controls',()=>{
  const control=(tagName:string,name:string|null,checked=false)=>({
    tagName,checked,getAttribute:(field:string)=>field==='name'?name:null,
  });
  const first=control('INPUT','feat-picker-draft'), selected=control('INPUT','feat-picker-draft',true);
  const ordinary=control('INPUT','unrelated'), confirm=control('BUTTON',null), defer=control('BUTTON',null);
  it('takes exactly one Tab stop for the whole picker group and preserves unrelated controls',()=>{
    expect(featPickerFocusCycle([first,selected,ordinary,confirm,defer])).toEqual([selected,ordinary,confirm,defer]);
    expect(featPickerFocusCycle([first,ordinary,confirm,defer])).toEqual([first,ordinary,confirm,defer]);
    expect(featPickerFocusCycle([ordinary,confirm,defer])).toEqual([ordinary,confirm,defer]);
  });
  it('wraps arrows independently from Tab and escape',()=>{
    expect(featPickerArrowTarget(0,3,'ArrowUp')).toBe(2);
    expect(featPickerArrowTarget(2,3,'ArrowRight')).toBe(0);
    expect(featPickerArrowTarget(1,3,'Tab')).toBeNull();
    expect(featPickerArrowTarget(1,3,'Escape')).toBeNull();
    expect(featPickerArrowTarget(0,0,'ArrowDown')).toBeNull();
  });
});
