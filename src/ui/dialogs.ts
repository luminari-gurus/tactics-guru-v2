/** `harm` marks a command that ends, discards or replaces progress for good. */
export interface DialogChoice { id: string; label: string; run: () => void; keepOpen?: boolean; harm?: boolean }
/** One native modal owner for battle actions, outcomes and persistence recovery. */
export class BattleDialogs {
  readonly element=document.createElement('dialog');
  private readonly abort=new AbortController();
  private returnFocus:(()=>HTMLElement|null)|null=null;
  private choices:readonly DialogChoice[]=[];
  private cancel:(()=>void)|null=null;
  private canCancel:(()=>boolean)|null=null;
  private focusCycle:((controls:readonly HTMLElement[])=>readonly HTMLElement[])|null=null;
  constructor(private readonly transition:()=>void, private readonly restart:()=>void, private readonly fallbackFocus?:()=>void) {
    this.element.id='battle-dialog';this.element.className='terrain';this.element.setAttribute('aria-labelledby','battle-dialog-title');
    this.element.setAttribute('aria-describedby','battle-dialog-message');
    this.element.innerHTML='<h2 id="battle-dialog-title"></h2><div id="battle-dialog-message"></div><div class="fit-controls"></div>';
    document.body.append(this.element); const signal=this.abort.signal;
    // A held confirmation key must not activate the next focused button (e.g. reset).
    document.addEventListener('keydown',event=>{
      if(event.repeat && (event.key==='Enter' || event.key===' ') && event.target instanceof Element && event.target.closest('button'))event.preventDefault();
    },{capture:true,signal});
    this.element.addEventListener('click',event=>{
      const button=(event.target as Element).closest('button');
      const choice=this.choices.find(c=>c.id===button?.id);
      if(choice){if(choice.keepOpen)choice.run();else this.close(choice.run);}
    },{signal});
    this.element.addEventListener('cancel',e=>{e.preventDefault();this.dismiss();},{signal});
    this.element.addEventListener('keydown',e=>{
      if(e.key!=='Tab')return;
      const available=[...this.element.querySelectorAll<HTMLElement>('button:not(:disabled):not([hidden]), input:not(:disabled):not([hidden])')];
      const controls=this.focusCycle?.(available)??available;
      if(!controls.length){e.preventDefault();return;}
      // WebKit's native Tab policy can skip buttons and leave the document.
      // Own the complete cycle, including focus initially on the dialog itself.
      const current=controls.findIndex(control=>control===document.activeElement);
      const next=current<0?(e.shiftKey?controls.length-1:0)
        :(current+(e.shiftKey?-1:1)+controls.length)%controls.length;
      e.preventDefault();controls[next].focus();
    },{signal});
  }
  get open(){return this.element.open;}
  show(title:string,message:string,accept:(()=>void)|null,cancel:(()=>void)|null) {
    const choices:DialogChoice[]=[];
    if(accept)choices.push({id:'dialog-confirm',label:'Confirm',run:accept});
    if(cancel)choices.push({id:'dialog-cancel',label:'Cancel',run:cancel});
    choices.push({id:'dialog-restart',label:'Restart battle',run:this.restart});
    this.showChoices(title,message,choices,cancel??(()=>{}));
  }
  showChoices(title:string,message:string|HTMLElement,choices:readonly DialogChoice[],cancel:(()=>void)|null=null,
    options:{focusTitle?:boolean; returnFocus?:()=>HTMLElement|null; canCancel?:()=>boolean;
      focusCycle?:(controls:readonly HTMLElement[])=>readonly HTMLElement[]}={}) {
    if(options.returnFocus)this.returnFocus=options.returnFocus;
    else if(!this.open){
      const prior=document.activeElement as HTMLElement|null;
      this.returnFocus=()=>prior;
    }
    this.choices=choices;this.cancel=cancel;
    this.canCancel=options.canCancel??null;this.focusCycle=options.focusCycle??null;
    const heading=this.element.querySelector<HTMLHeadingElement>('#battle-dialog-title')!;
    heading.textContent=title;
    heading.toggleAttribute('autofocus', options.focusTitle === true);
    if(options.focusTitle)heading.tabIndex=-1;
    else heading.removeAttribute('tabindex');
    this.element.querySelector('#battle-dialog-message')!.replaceChildren(message);
    if(typeof message==='string')this.element.setAttribute('aria-describedby','battle-dialog-message');
    else this.element.removeAttribute('aria-describedby');
    this.element.querySelector('.fit-controls')!.replaceChildren(...choices.map(choice=>{
      const button=document.createElement('button');button.type='button';button.id=choice.id;button.textContent=choice.label;button.classList.toggle('tile-harm',choice.harm===true);return button;
    }));
    this.transition();
    if(!this.open)this.element.showModal();
    else if(options.focusTitle)heading.focus();
    else this.element.querySelector('button')?.focus();
  }
  dismiss(){if(this.cancel && (!this.canCancel || this.canCancel()))this.close(this.cancel);}
  close(callback:(()=>void)|null=null){
    const returnFocus=this.returnFocus;
    this.returnFocus=null;
    this.choices=[];this.cancel=null;this.canCancel=null;this.focusCycle=null;this.element.close();this.transition();
    callback?.();
    // The callback can disable the invoker or open a replacement modal.
    if(this.open)return;
    const prior=returnFocus?.();
    if(prior?.isConnected && prior!==document.body && prior!==document.documentElement && !prior.closest('dialog') && !prior.matches(':disabled')) {
      prior.focus();
      if(document.activeElement===prior){
        // Native dialog restoration can already have focused an offscreen
        // control, making focus() alone a no-op in the nested battle scroller.
        prior.scrollIntoView({block:'nearest',inline:'nearest'});
        return;
      }
    }
    if(this.fallbackFocus)this.fallbackFocus();
    else document.querySelector<HTMLElement>('#fit-restart')?.focus();
  }
  dispose(){this.abort.abort();this.element.close();this.element.remove();this.choices=[];this.cancel=null;this.canCancel=null;this.focusCycle=null;}
}
