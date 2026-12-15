import { assert, expect, it } from 'vitest';
import { classFeatCandidates } from '../../src/content/classFeatCandidates';
import { HERO_IDS } from '../../src/content/constants';
import { CLASS_FEAT_L10_PLAYTEST_POLICY as pin, classFeatL10PlaytestOffers as offers,
  chooseClassFeatL10PlaytestCandidate as choose, readClassFeatL10PlaytestLedger as readLedger,
  readClassFeatL10PlaytestPolicy as readPin } from '../../src/domain/classFeatL10PlaytestPolicy';
import { awardClassFeatXp, chooseClassFeatCandidate, classFeatLevel, freshClassFeatLedger,
  nextClassFeatOffer, type ClassFeatLedger } from '../../src/domain/classFeatProgression';

it('requires the exact pinned local Dungeon descriptor; no default admission or other mode',()=>{
  const ledger=freshClassFeatLedger('mage');
  expect(Object.isFrozen(pin)).toBe(true);
  expect(readPin(JSON.parse(JSON.stringify(pin)))).toBe(pin);
  expect(offers(pin,ledger)).toEqual({pending:0,offer:null});
  for(const excluded of [null,undefined,'legacy',{...pin,mode:'short-run'},{...pin,mode:'ranked'},
    {...pin,mode:'standalone'},{...pin,id:'future'},{...pin,progression:'future'},
    {...pin,candidates:'future'},{...pin,offerThrough:12},{...pin,extra:true}]) {
    expect(offers(excluded,ledger)).toBeNull();
    expect(choose(excluded,ledger,{})).toEqual({ok:false,reason:'incompatiblePlaytest'});
  }
});

it.each(HERO_IDS)('exposes all five qualified %s pairs and keeps older choices available',heroId=>{
  let ledger:ClassFeatLedger={...freshClassFeatLedger(heroId),xp:4_200};
  const seen=new Set<string>();
  for(const [index,tier] of [2,4,6,8,10].entries()) {
    const view=offers(pin,ledger);assert(view?.offer);
    expect(view.pending).toBe(5-index);
    expect(view.offer.earnedTier).toBe(tier);
    const pair=view.offer.options.filter(candidate=>candidate.tier===tier);
    expect(pair.map(({id})=>id)).toEqual(classFeatCandidates.filter(candidate=>candidate.heroId===heroId && candidate.tier===tier).map(({id})=>id));
    pair.forEach(({id})=>seen.add(id));
    expect(view.offer.options.some(candidate=>candidate.tier===tier-2)).toBe(index>0);
    const choice=choose(pin,ledger,{heroId,earnedTier:tier,candidateId:pair[0].id});assert(choice.ok);
    ledger=choice.ledger;
  }
  expect(seen.size).toBe(10);
  expect(offers(pin,ledger)).toEqual({pending:0,offer:null});
  expect(nextClassFeatOffer(ledger)?.earnedTier).toBe(12);
  const future=nextClassFeatOffer(ledger)!;
  const request={heroId,earnedTier:future.earnedTier,candidateId:future.options.find(candidate=>candidate.tier===future.earnedTier)!.id};
  expect(choose(pin,ledger,request)).toEqual({ok:false,reason:'noPlaytestOffer'});
  const ordinary=chooseClassFeatCandidate(ledger,request);assert(ordinary.ok);
  expect(readLedger(pin,ordinary.ledger)).toBeNull();
});

it('continues XP and keeps a deferred L10 choice after L11/L12 reload without exposing L12',()=>{
  const heroId='mage';
  let ledger:ClassFeatLedger={...freshClassFeatLedger(heroId),xp:1_799};
  for(const tier of [2,4,6,8]) {
    const older=offers(pin,ledger)?.offer;assert(older?.earnedTier===tier);
    const pick=choose(pin,ledger,{heroId,earnedTier:tier,candidateId:older.options.find(c=>c.tier===tier)!.id});assert(pick.ok);
    ledger=pick.ledger;
  }
  expect(offers(pin,ledger)).toEqual({pending:0,offer:null});
  for(const [xp,level] of [[1800,10],[2040,11],[2280,12],[4200,20]]) {
    const reloaded=JSON.parse(JSON.stringify({...ledger,xp}));
    expect(classFeatLevel(reloaded.xp)).toBe(level);
    const view=offers(pin,reloaded);assert(view?.offer);
    expect(view.pending).toBe(1);
    expect(view.offer.earnedTier).toBe(10);
    expect(view.offer.options.every(candidate=>candidate.tier<=10)).toBe(true);
    expect(choose(pin,reloaded,{heroId,earnedTier:10,candidateId:'class-feat:mage:chain-lightning'}))
      .toEqual({ok:false,reason:'notOffered'});
    const carried=view.offer.options.find(candidate=>candidate.tier<10);assert(carried);
    const chosen=choose(pin,reloaded,{heroId,earnedTier:10,candidateId:carried.id});assert(chosen.ok);
    expect(chosen.ledger).toMatchObject({xp,picks:[...ledger.picks,{earnedTier:10,candidateId:carried.id}]});
    expect(offers(pin,chosen.ledger)).toEqual({pending:0,offer:null});
    const more=awardClassFeatXp(chosen.ledger,9_999,true);assert(more.ok);
    expect(more.ledger).toEqual({...chosen.ledger,xp:4200});
    expect(offers(pin,more.ledger)).toEqual({pending:0,offer:null});
  }
});
