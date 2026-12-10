import { afterEach, expect, it, vi } from 'vitest';
import { BattleDialogs } from '../../src/ui/dialogs';

afterEach(() => vi.unstubAllGlobals());

it('scopes picker focus and cancellation overrides to a single modal and resolves focus after close', () => {
  let active: ElementStub | null = null;
  let launcher: ElementStub;
  class ElementStub extends EventTarget {
    isConnected = true;
    open = false;
    id = '';
    textContent = '';
    readonly scrollIntoView = vi.fn();
    // oxlint-disable-next-line typescript/no-this-alias -- records focused stub element
    focus() { active = this; }
    setAttribute() {}
    toggleAttribute() {}
    removeAttribute() {}
    append() {}
    closest() { return null; }
    matches() { return false; }
    replaceChildren() {}
    showModal() { this.open = true; title.focus(); }
    close() { this.open = false; }
    querySelector(selector: string) {
      return selector === '#battle-dialog-title' ? title : selector === '#battle-dialog-message' ? message :
        selector === '.fit-controls' ? controls : first;
    }
    querySelectorAll() { return [first, second, defer]; }
  }
  const dialog=new ElementStub(),title=new ElementStub(),message=new ElementStub(),controls=new ElementStub();
  const first=new ElementStub(),second=new ElementStub(),defer=new ElementStub();
  const document=Object.assign(new EventTarget(),{
    body:new ElementStub(),documentElement:new ElementStub(),
    createElement:(tag:string)=>tag==='dialog'?dialog:new ElementStub(),
  });
  Object.defineProperty(document,'activeElement',{get:()=>active});
  vi.stubGlobal('document',document);
  const dialogs=new BattleDialogs(()=>{},()=>{});
  const closed=vi.fn(), replacementLauncher=new ElementStub();
  launcher = new ElementStub();
  let allow=false;
  dialogs.showChoices('Picker','Message',[],closed,{
    focusTitle:true,canCancel:()=>allow,focusCycle:(buttons)=>buttons.slice(1),returnFocus:()=>launcher as unknown as HTMLElement,
  });
  const tab=()=>dialog.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'Tab',shiftKey:false}));
  tab();
  expect(active).toBe(second);
  tab();
  expect(active).toBe(defer);
  const escape=()=>dialog.dispatchEvent(new Event('cancel',{cancelable:true}));
  escape();
  expect(closed).not.toHaveBeenCalled();
  expect(dialogs.open).toBe(true);
  allow=true;
  launcher=replacementLauncher;
  escape();
  expect(dialogs.open).toBe(false);
  expect(closed).toHaveBeenCalledOnce();
  expect(active).toBe(replacementLauncher);
  expect(replacementLauncher.scrollIntoView).toHaveBeenCalledOnce();

  const ordinary=vi.fn();
  dialogs.showChoices('Other modal','Message',[],ordinary,{ focusTitle:true });
  tab();
  expect(active).toBe(first);
  escape();
  expect(ordinary).toHaveBeenCalledOnce();
});
