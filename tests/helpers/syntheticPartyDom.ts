// Small DOM surface for the real Dungeon/chooser components in the Node unit
// runner. Layout, scrolling, and native keyboard serialization are not modeled.
export function syntheticPartyDom() {
  let active: ElementNode | null = null;
  class ElementNode extends EventTarget {
    readonly children: ElementNode[] = [];
    readonly dataset: Record<string, string> = {};
    readonly attributes = new Map<string,string>();
    readonly classList = { toggle: (value:string, on:boolean) => {
      const classes = new Set(this.className.split(' ').filter(Boolean));
      if (on) classes.add(value); else classes.delete(value);
      this.className = [...classes].join(' ');
    } };
    readonly tagName: string;
    parentElement: ElementNode | null = null;
    id = ''; className = ''; value = ''; name = ''; type = '';
    open = false; disabled = false; checked = false; hidden = false;
    onclick: (()=>void) | null = null;
    private text = '';
    constructor(tag:string) { super(); this.tagName = tag.toUpperCase(); }
    get textContent(): string { return this.text + this.children.map(node=>node.textContent).join(''); }
    set textContent(text:string) { this.replaceChildren(); this.text = text; }
    get isConnected(): boolean { return body.contains(this); }
    get previousElementSibling() {
      const siblings = this.parentElement?.children ?? [];
      return siblings[siblings.indexOf(this)-1];
    }
    get options() { return this.children; }
    set innerHTML(markup:string) {
      // The shared BattleDialogs scaffold has only direct siblings with
      // their attribute names; the components themselves use DOM methods.
      const nodes = [...markup.matchAll(/<(h2|div) (id|class)="([^"]+)"><\/\1>/g)].map(([,tag,attr,value])=>{
        const node = new ElementNode(tag);
        if (attr==='id') node.id=value; else node.className=value;
        return node;
      });
      this.replaceChildren(...nodes);
    }
    append(...nodes:(ElementNode|string)[]) { this.insert(this.children.length,nodes); }
    prepend(...nodes:(ElementNode|string)[]) { this.insert(0,nodes); }
    private insert(index:number,nodes:(ElementNode|string)[]) {
      for (const child of nodes) {
        if (typeof child==='string') { this.text += child; continue; }
        child.remove();
        child.parentElement=this; this.children.splice(index++,0,child);
      }
    }
    after(node:ElementNode) {
      const parent=this.parentElement;
      if (parent) parent.insert(parent.children.indexOf(this)+1,[node]);
    }
    replaceWith(node:ElementNode) {
      const parent=this.parentElement;
      if (parent) { const index=parent.children.indexOf(this); this.remove(); parent.insert(index,[node]); }
    }
    remove() {
      const parent=this.parentElement;
      if (!parent) return;
      parent.children.splice(parent.children.indexOf(this),1);
      this.parentElement=null;
    }
    replaceChildren(...nodes:(ElementNode|string)[]) {
      for (const child of [...this.children]) child.remove();
      this.text=''; this.append(...nodes);
    }
    setAttribute(key:string,value:string) { this.attributes.set(key,value); }
    getAttribute(key:string) { return this.attributes.get(key) ?? (key==='name' ? this.name : null); }
    removeAttribute(key:string) { this.attributes.delete(key); }
    toggleAttribute(key:string,value:boolean) { if(value) this.setAttribute(key,''); else this.removeAttribute(key); }
    // oxlint-disable-next-line typescript/no-this-alias -- records focused stub element
    focus() { if (this.isConnected && !this.disabled) active=this; }
    scrollIntoView() {}
    contains(node:unknown):boolean { return this===node || this.children.some(child=>child.contains(node)); }
    showModal() { this.open=true; this.querySelector('#battle-dialog-title')?.focus(); }
    close() { this.open=false; }
    closest(selector:string):ElementNode|null { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
    matches(selector:string):boolean {
      if (selector.startsWith('#')) return this.id===selector.slice(1);
      if (selector.startsWith('.')) return this.className.split(' ').includes(selector.slice(1));
      if (selector==='details[open]') return this.tagName==='DETAILS' && this.open;
      if (selector===':disabled') return this.disabled;
      return this.tagName===selector.toUpperCase();
    }
    querySelectorAll(selector:string):ElementNode[] {
      if (selector.startsWith(':scope > ')) return this.children.filter(child=>child.matches(selector.slice(9)));
      return this.children.flatMap(child=>[...(child.matches(selector)?[child]:[]),...child.querySelectorAll(selector)]);
    }
    querySelector(selector:string):ElementNode|null { return this.querySelectorAll(selector)[0] ?? null; }
    click() {
      if (this.disabled) return;
      this.onclick?.();
      const dialog=this.closest('dialog');
      if (dialog) {
        const event=new Event('click');
        Object.defineProperty(event,'target',{ value:this });
        dialog.dispatchEvent(event);
      }
    }
  }
  const body = new ElementNode('body');
  const document = Object.assign(new EventTarget(),{
    body, documentElement:body,
    createElement:(tag:string)=>new ElementNode(tag),
    querySelector:(selector:string)=>body.querySelector(selector),
  });
  Object.defineProperty(document,'activeElement',{ get:()=>active });
  return { document, ElementNode, body, active:()=>active };
}
