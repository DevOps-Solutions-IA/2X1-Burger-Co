'use client';

import { useEffect, useRef, useState } from 'react';
import { X, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch } from '@/lib/api';
import { formatCurrency } from '@/lib/format';
import { filterWaiterCatalog, groupWaiterCatalog, waiterCatalogCategories } from './waiter-catalog';

type Product = { id: string; code: string; name: string; isActive: boolean; kind: 'PREPARED' | 'DIRECT_STOCK';
  salePrice: string | number; currentStock: string | number; trackStock?: boolean; category: { name: string; slug?: string } };
type Line = { productId: string; name: string; quantity: number; unitPrice: number };
type Pending = { type: 'TAKEAWAY'; expectedCashSessionId: string; clientMutationId: string; customerName: string; customerPhone?: string; notes: string; items: Line[] };
// Same admissible phone forms as the automatic WhatsApp recipient contract.
export function normalizeTakeawayPhone(raw: string): string | null {
  if (!/^[+0-9() .-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (/^3\d{9}$/.test(digits)) return '57' + digits;
  return /^573\d{9}$/.test(digits) ? digits : null;
}
// Presentation only: exact names after accent, punctuation and emoji normalization.
const comboOrder = ['hamburguesa 2x1', 'doble todo', 'maxy family', 'hamburguesa sencilla', 'combo 1', 'triple todo', 'doble todo coca 400 ml'];
export function takeawayComboRank(name: string): number {
  const key = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\b2 x 1\b/g, '2x1').replace(/\bmaxi family\b/g, 'maxy family');
  const rank = comboOrder.indexOf(key);
  return rank < 0 ? comboOrder.length : rank;
}

function CompactNotice({ kind, title, detail }: {kind:'closed'|'pending'|'error'; title?:string; detail:string}) {
  const colors = kind === 'error' ? ['#fef2f2','#b91c1c'] : kind === 'pending' ? ['#fff7ed','#9a3412'] : ['#fffbeb','#854d0e'];
  return <div role={kind === 'error' ? 'alert' : 'status'} data-testid={'waiter-takeaway-notice-'+kind}
    style={{display:'flex',alignItems:'center',gap:8,borderRadius:8,padding:'7px 10px',backgroundColor:colors[0],color:colors[1],fontSize:12,lineHeight:'17px',minWidth:0}}>
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{flexShrink:0}}>
      {kind === 'closed' ? <><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></> : kind === 'pending' ? <><path d="M1 1l22 22M3 9a15 15 0 0 1 5-3m4-1a15 15 0 0 1 10 4M5 13a10 10 0 0 1 5-2m5 1 4 2M9 17a4 4 0 0 1 6 0"/><circle cx="12" cy="20" r="1"/></> : <><circle cx="12" cy="12" r="10"/><path d="M12 8v4m0 4h.01"/></>}
    </svg>
    <div style={{minWidth:0,overflowWrap:'anywhere'}}>{title ? <strong style={{fontWeight:600,display:'block'}}>{title}</strong> : null}<span>{detail}</span></div>
  </div>;
}

const money = (n: number) => formatCurrency(n).replace('\u00a0', ' ');

export function WaiterTakeawayComposer({ actorId, cashSessionId, products, catalogReady, onClose, onSaved }: {
  actorId: string; cashSessionId: string | null; products: Product[]; catalogReady: boolean;
  onClose: () => void; onSaved: () => Promise<void>;
}) {
  const storageKey = 'waiter-takeaway-pending-v1:' + encodeURIComponent(actorId);
  const [ready, setReady] = useState(false);
  const [category, setCategory] = useState('Combos');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<Line[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const entry = JSON.parse(raw) as Pending;
        if (entry.type !== 'TAKEAWAY' || !entry.clientMutationId || !entry.expectedCashSessionId || !Array.isArray(entry.items) || !entry.items.length) throw new Error('Borrador inválido');
        setPending(entry); setItems(entry.items); setName(entry.customerName); setPhone(entry.customerPhone ?? ''); setNotes(entry.notes);
      }
      setReady(true);
    } catch { setError('No se puede recuperar el pedido pendiente. Solicita revisión de caja.'); }
  }, [storageKey]);
  const locked = !!pending || busy || !ready;
  const wrongCash = !!pending && pending.expectedCashSessionId !== cashSessionId;
  const validName = name.trim().length > 0 && name.trim().length <= 120;
  const normalizedPhone = normalizeTakeawayPhone(phone);
  const total = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const groups = groupWaiterCatalog(filterWaiterCatalog(products, category, search)).map(group => group.category === 'Combos' ? { ...group, products: [...group.products].sort((a,b) => takeawayComboRank(a.name) - takeawayComboRank(b.name)) } : group);
  const add = (product: Product) => {
    if (locked || !catalogReady) return;
    setItems(old => {
      const line = old.find(item => item.productId === product.id);
      if (product.kind === 'DIRECT_STOCK' && product.trackStock !== false && Number(product.currentStock) < (line?.quantity ?? 0) + 1) return old;
      return line ? old.map(item => item.productId === product.id ? { ...item, quantity: item.quantity + 1 } : item)
        : [...old, { productId: product.id, name: product.name, unitPrice: Number(product.salePrice), quantity: 1 }];
    });
  };
  const submit = async () => {
    if (inFlight.current || !ready || !cashSessionId || wrongCash || !items.length || (!pending && (!catalogReady || !validName || !normalizedPhone))) return;
    inFlight.current = true; setBusy(true); setError('');
    try {
      const operation: Pending = pending ?? { type: 'TAKEAWAY', expectedCashSessionId: cashSessionId,
        clientMutationId: crypto.randomUUID(), customerName: name.trim(), customerPhone: normalizedPhone!, notes: notes.trim(), items };
      // Persist exact intent before transmission; retry always reuses the same mutation ID.
      localStorage.setItem(storageKey, JSON.stringify(operation)); setPending(operation);
      await apiFetch('/orders/waiter-sync', { method: 'POST', body: JSON.stringify({
        type: operation.type, expectedCashSessionId: operation.expectedCashSessionId, clientMutationId: operation.clientMutationId,
        customerName: operation.customerName, customerPhone: operation.customerPhone, notes: operation.notes, status: 'OPEN',
        items: operation.items.map(({ productId, quantity }) => ({ productId, quantity })),
      }) });
      localStorage.removeItem(storageKey);
      setPending(null); setItems([]); setName(''); setPhone(''); setNotes('');
      toast.success('Comanda guardada correctamente.', { duration: 3000 });
      onClose(); void onSaved().catch(() => undefined);
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) { localStorage.removeItem(storageKey); setPending(null); }
      setError(e instanceof Error ? e.message : 'No se pudo confirmar el pedido. Reintenta sin duplicarlo.'); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return <section className="min-w-0 space-y-4 p-3.5 sm:p-5 lg:p-6" data-testid="waiter-takeaway-composer">
    <header className="-mx-3.5 -mt-3.5 mb-4 rounded-t-2xl bg-black px-4 py-4 sm:-mx-5 sm:-mt-5 sm:px-5 lg:-mx-6 lg:-mt-6">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <button type="button" aria-label="Volver a mesas" disabled={busy} onClick={() => {
            if (pending || !items.length || window.confirm('¿Salir del borrador sin enviar?')) onClose();
          }} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-stone-300 hover:bg-white/20"><X className="h-4 w-4" /></button>
          <div className="min-w-0"><h1 className="break-words text-[1.2rem] font-extrabold !text-white [overflow-wrap:anywhere]" style={{color:'#fff'}}>Mostrador</h1><p className="text-[11px] !text-stone-300" style={{color:'#d6d3d1'}}>Para llevar · Sin mesa</p></div>
        </div>
        <span data-testid="waiter-takeaway-cash-state" style={{display:'inline-flex',alignItems:'center',gap:5,flexShrink:0,borderRadius:999,padding:'4px 8px',fontSize:11,fontWeight:600,backgroundColor:cashSessionId?'#173b28':'#392e1c',color:cashSessionId?'#86efac':'#fcd34d'}}><span aria-hidden="true" style={{width:6,height:6,borderRadius:'50%',backgroundColor:cashSessionId?'#4ade80':'#fbbf24'}}/>{cashSessionId ? 'Caja abierta' : 'Caja cerrada'}</span>
      </div>
    </header>
    {wrongCash || error || pending || !cashSessionId ? <div style={{display:'grid',gap:6}}>
      {wrongCash ? <CompactNotice kind="error" title="Pedido pendiente de otra caja" detail="Se conserva para revisión y no se reenviará."/> : error ? <CompactNotice kind="error" title="No se pudo guardar la comanda" detail={error}/> : pending ? <CompactNotice kind="pending" title="Envío pendiente de confirmación" detail="Reintentar conserva el mismo pedido."/> : null}
      {!cashSessionId && !wrongCash ? <CompactNotice kind="closed" detail="Abre caja para guardar comandas."/> : null}
    </div> : null}
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.62fr)] lg:items-start lg:gap-5">
    <div className="min-w-0 space-y-3">
      <p role="status" className="text-[12px] font-semibold text-stone-600">{groups.reduce((n,g)=>n+g.products.length,0)} de {products.filter(p=>p.isActive).length} productos activos</p>
      <div className="space-y-2"><label htmlFor="takeaway-search" className="text-[12px] font-bold text-ink">Buscar producto</label><div className="relative"><Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" /><Input id="takeaway-search" type="search" autoComplete="off" placeholder="Nombre o código" className="h-11 pl-10" value={search} onChange={e=>setSearch(e.target.value)} /></div></div>
      <div role="group" aria-label="Categorias de productos" className="grid min-w-0 grid-cols-4 gap-1.5">
        {waiterCatalogCategories(products).map(cat=><button key={cat} type="button" aria-pressed={category===cat} onClick={()=>setCategory(cat)} className="flex min-h-11 min-w-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-brand-400"><span className={`flex min-h-7 w-full items-center justify-center rounded-full border px-1.5 py-1 text-[11px] font-bold leading-tight transition ${category===cat?'border-brand-500 bg-brand-500 text-ink':'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'}`}>{cat}</span></button>)}
      </div>
      {groups.reduce((n,g)=>n+g.products.length,0)>10 ? <p className="text-[11px] text-stone-500">Desplaza la lista para ver todos los productos.</p>:null}
      <div role="region" aria-label="Productos vendibles" tabIndex={0} className={groups.reduce((n,g)=>n+g.products.length,0)>10?'max-h-[min(32rem,62dvh)] overflow-y-auto overscroll-contain rounded-xl pr-1':''}>
        <div className="space-y-4 pr-0.5">{groups.map(group=><section key={group.category} className="min-w-0 space-y-2">
          {category==='Todos'?<h2 className="break-words text-[12px] font-bold text-stone-600">{group.category}</h2>:null}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">{group.products.map(product=><button type="button" key={product.id} data-testid={'waiter-takeaway-product-'+product.id} disabled={locked||!catalogReady||(product.kind==='DIRECT_STOCK'&&product.trackStock!==false&&Number(product.currentStock)<=0)} onClick={()=>add(product)}
            className={`flex min-h-[4.5rem] min-w-0 flex-col justify-between gap-1.5 rounded-xl border px-2.5 py-2 text-left transition focus-visible:ring-2 focus-visible:ring-brand-400 hover:border-brand-300 disabled:opacity-40 ${items.some(i=>i.productId===product.id)?'border-brand-400 bg-brand-50/40':'border-stone-200 bg-white'}`}>
            <p className="min-w-0 break-words text-[13px] font-extrabold leading-snug text-ink [overflow-wrap:anywhere]">{product.name}</p><div className="flex min-w-0 flex-wrap items-center justify-between gap-1"><p className="text-[13px] font-black leading-snug text-brand-600 tabular-nums">{money(Number(product.salePrice))}</p><span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500 text-[13px] font-black text-ink">+</span></div>
          </button>)}</div></section>)}</div>
      </div>
      {!groups.length?<p className="py-8 text-center text-[12px] text-stone-500">No hay productos que coincidan.</p>:null}
    </div>
    <div className="min-w-0 space-y-3 lg:sticky lg:top-3">
      {items.length>0?<div className="rounded-2xl border border-brand-200 bg-brand-50/30 p-3 sm:p-4">
        <div className="mb-3 flex min-w-0 items-center justify-between gap-2"><div><p className="text-[13px] font-extrabold text-ink">Comanda</p><p className="text-[10px] text-stone-500">{items.length} items · Mostrador</p></div><button type="button" disabled={locked} onClick={()=>setItems([])} className="min-h-11 shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold text-red-500 hover:bg-red-50">Limpiar</button></div>
        <div className="space-y-1.5">{items.map(item=><div key={item.productId} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-xl bg-white px-2 py-1 shadow-sm min-[420px]:grid-cols-[auto_minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_auto]">
          <div className="col-span-1 row-start-2 flex shrink-0 items-center min-[420px]:col-start-1 min-[420px]:row-start-1 lg:row-start-2">
            <button type="button" disabled={locked} aria-label={'Reducir '+item.name} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-brand-400" onClick={()=>setItems(old=>old.map(line=>line.productId===item.productId?{...line,quantity:line.quantity-1}:line).filter(line=>line.quantity>0))}><span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full border border-stone-200 bg-white text-[13px] font-bold text-stone-500">-</span></button>
            <span className="min-w-[1.25rem] text-center text-[13px] font-bold tabular-nums">{item.quantity}</span>
            <button type="button" disabled={locked||!catalogReady} aria-label={'Aumentar '+item.name} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-brand-400" onClick={()=>{const product=products.find(p=>p.id===item.productId&&p.isActive);if(product)add(product);}}><span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-500 text-[13px] font-bold text-ink">+</span></button>
          </div><span className="col-span-2 row-start-1 min-w-0 break-words text-[12px] font-bold text-ink [overflow-wrap:anywhere] min-[420px]:col-span-1 min-[420px]:col-start-2 lg:col-span-2 lg:col-start-1">{item.name}</span><span className="col-start-2 row-start-2 min-w-0 text-right text-[13px] font-extrabold text-ink tabular-nums min-[420px]:col-start-3 min-[420px]:row-start-1 lg:col-start-2 lg:row-start-2">{money(item.unitPrice*item.quantity)}</span>
        </div>)}</div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-brand-100 pt-3"><span className="text-[12px] font-extrabold uppercase tracking-[0.1em] text-stone-500">Total</span><span className="text-right text-[1.2rem] font-black text-ink tabular-nums">{money(total)}</span></div>
      </div>:<div className="rounded-2xl border border-dashed border-stone-300 bg-stone-50/50 p-6 text-center"><p className="text-[13px] font-bold text-stone-400">Carrito vacío</p><p className="mt-1 text-[11px] text-stone-400">Agrega productos desde el menú</p></div>}
      <div className="space-y-2"><label htmlFor="takeaway-customer" className="text-[12px] font-bold text-ink">Nombre del cliente <span className="text-red-600">*</span></label><Input id="takeaway-customer" data-testid="waiter-takeaway-customer" required aria-required="true" maxLength={120} disabled={locked} value={name} onChange={e=>setName(e.target.value)} placeholder="Escribe el nombre del cliente" className="h-11" />{!validName&&!pending?<p className="text-[11px] text-stone-500">Obligatorio para identificar el pedido en caja y cocina.</p>:null}</div>
      <div className="space-y-2"><label htmlFor="takeaway-phone" className="text-[12px] font-bold text-ink">Teléfono del cliente <span className="text-red-600">*</span></label><Input id="takeaway-phone" data-testid="waiter-takeaway-phone" type="tel" inputMode="tel" autoComplete="tel" required aria-required="true" aria-invalid={Boolean(phone && !normalizedPhone)} maxLength={24} disabled={locked} value={phone} onChange={e=>setPhone(e.target.value)} placeholder="300 123 4567" className="h-11" />{!normalizedPhone&&!pending?<p className="text-[11px] text-stone-500">Celular colombiano válido (10 dígitos, con o sin +57). Recibirá el aviso cuando el pedido esté listo.</p>:null}</div>
      <div className="mt-4">
        <div className="mb-2 flex flex-wrap items-center gap-1.5">{['Sin cebolla','Sin salsas','Bien asada','Para llevar'].map(n=><button key={n} type="button" disabled={locked} onClick={()=>setNotes(prev=>prev.includes(n)?prev.replace(n,'').trim():`${prev} ${n}`.trim())} aria-pressed={notes.includes(n)} className="flex min-h-11 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-brand-400"><span className={`rounded-full px-2.5 py-1 text-[10px] font-bold transition ${notes.includes(n)?'border border-brand-500 bg-brand-500 text-ink':'border border-stone-200 bg-white text-stone-500 hover:bg-stone-50'}`}>{n}</span></button>)}</div>
        <div className="relative"><input type="text" disabled={locked} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Instrucciones especiales..." className="min-h-11 w-full rounded-xl border border-stone-200 bg-white py-2.5 pl-3.5 pr-12 text-[12px] font-medium text-ink placeholder:text-stone-400 focus:border-brand-400 focus:outline-none focus:ring-1 focus:ring-brand-200" />{notes?<button type="button" disabled={locked} aria-label="Limpiar indicaciones" onClick={()=>setNotes('')} className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-stone-400 hover:text-stone-600"><X className="h-3.5 w-3.5" /></button>:null}</div>
      </div>
      <Button type="button" data-testid="waiter-takeaway-save" disabled={!ready||busy||wrongCash||!cashSessionId||!items.length||(!pending&&(!catalogReady||!validName||!normalizedPhone))} onClick={()=>void submit()} className="h-auto min-h-12 w-full whitespace-normal rounded-2xl px-3 py-3 text-[14px] font-extrabold shadow-md">{busy?'Guardando...':pending?'Reintentar envío':'Guardar comanda'}</Button>
    </div></div>
  </section>;
}
