'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api';
import { formatCurrency } from '@/lib/format';
import { filterWaiterCatalog, groupWaiterCatalog, waiterCatalogCategories } from './waiter-catalog';

type Product = { id: string; code: string; name: string; isActive: boolean; kind: 'PREPARED' | 'DIRECT_STOCK';
  salePrice: string | number; currentStock: string | number; trackStock?: boolean; category: { name: string; slug?: string } };
type Line = { productId: string; name: string; quantity: number; unitPrice: number };
type Pending = { type: 'TAKEAWAY'; expectedCashSessionId: string; clientMutationId: string; customerName: string; notes: string; items: Line[] };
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
        setPending(entry); setItems(entry.items); setName(entry.customerName); setNotes(entry.notes);
      }
      setReady(true);
    } catch { setError('No se puede recuperar el pedido pendiente. Solicita revisión de caja.'); }
  }, [storageKey]);
  const locked = !!pending || busy || !ready;
  const wrongCash = !!pending && pending.expectedCashSessionId !== cashSessionId;
  const total = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const groups = groupWaiterCatalog(filterWaiterCatalog(products, category, search));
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
    if (inFlight.current || !ready || !cashSessionId || wrongCash || !items.length || (!pending && !catalogReady)) return;
    inFlight.current = true; setBusy(true); setError('');
    try {
      const operation: Pending = pending ?? { type: 'TAKEAWAY', expectedCashSessionId: cashSessionId,
        clientMutationId: crypto.randomUUID(), customerName: name.trim(), notes: notes.trim(), items };
      // Persist exact intent before transmission; retry always reuses the same mutation ID.
      localStorage.setItem(storageKey, JSON.stringify(operation)); setPending(operation);
      await apiFetch('/orders/waiter-sync', { method: 'POST', body: JSON.stringify({
        type: operation.type, expectedCashSessionId: operation.expectedCashSessionId, clientMutationId: operation.clientMutationId,
        customerName: operation.customerName, notes: operation.notes, status: 'OPEN',
        items: operation.items.map(({ productId, quantity }) => ({ productId, quantity })),
      }) });
      localStorage.removeItem(storageKey);
      setPending(null); setItems([]); setName(''); setNotes('');
      toast.success('Pedido de mostrador guardado');
      onClose(); void onSaved().catch(() => undefined);
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo confirmar el pedido. Reintenta sin duplicarlo.'); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return <section className="min-w-0 space-y-4 p-3.5 sm:p-5" data-testid="waiter-takeaway-composer">
    <header className="flex items-center justify-between gap-2 rounded-2xl bg-black p-4 text-white">
      <div className="min-w-0"><h1 className="text-lg font-extrabold !text-white">Mostrador</h1><p className="text-xs text-stone-300">Para llevar · Sin mesa</p></div>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => {
        if (pending || !items.length || window.confirm('¿Salir del borrador sin enviar?')) onClose();
      }}>Volver</Button>
    </header>
    {error || wrongCash ? <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{wrongCash ? 'Pedido pendiente de otra caja. Se conserva para revisión y no se reenviará.' : error}</p> : null}
    {pending && !wrongCash ? <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Envío pendiente de confirmación. Reintentar conserva el mismo pedido.</p> : null}
    <Input aria-label="Buscar producto" placeholder="Nombre o código" value={search} onChange={e => setSearch(e.target.value)} />
    <div role="group" aria-label="Categorias de productos" className="grid grid-cols-4 gap-1.5">
      {waiterCatalogCategories(products).map(cat => <button key={cat} type="button" aria-pressed={category === cat} onClick={() => setCategory(cat)}
        className="flex min-h-11 min-w-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-brand-400"><span className={`w-full rounded-full border px-1.5 py-1 text-[11px] font-bold ${category === cat ? 'border-brand-500 bg-brand-500 text-ink' : 'border-stone-200 bg-white text-stone-600'}`}>{cat}</span></button>)}
    </div>
    {groups.map(group => <section key={group.category} className="space-y-2">
      {category === 'Todos' ? <h2 className="text-xs font-bold">{group.category}</h2> : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">{group.products.map(product => <button type="button" key={product.id}
        data-testid={'waiter-takeaway-product-' + product.id} disabled={locked || !catalogReady || (product.kind === 'DIRECT_STOCK' && product.trackStock !== false && Number(product.currentStock) <= 0)}
        onClick={() => add(product)} className="flex min-h-[4.5rem] min-w-0 flex-col justify-between gap-1.5 rounded-xl border border-stone-200 bg-white px-2.5 py-2 text-left disabled:opacity-40">
        <span className="break-words text-[13px] font-extrabold [overflow-wrap:anywhere]">{product.name}</span><span className="flex flex-wrap items-center justify-between gap-1 text-[13px] font-black text-brand-600">{money(Number(product.salePrice))}<span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-500 text-ink">+</span></span>
      </button>)}</div>
    </section>)}
    <div className="space-y-3 rounded-2xl border border-brand-200 bg-brand-50/30 p-3">
      <h2 className="font-extrabold">Pedido para llevar</h2>
      {items.map(item => <div key={item.productId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-2 text-sm">
        <span className="min-w-0 flex-1 break-words font-bold">{item.name}</span><span>{item.quantity} × {money(item.unitPrice)}</span>
        <button type="button" disabled={locked} aria-label={'Reducir ' + item.name} className="min-h-11 min-w-11 rounded-full border" onClick={() => setItems(old => old.map(line => line.productId === item.productId ? { ...line, quantity: line.quantity - 1 } : line).filter(line => line.quantity > 0))}>−</button>
      </div>)}
      <div className="flex justify-between font-extrabold"><span>Total</span><span>{money(total)}</span></div>
      <label className="block text-xs font-bold">Cliente (opcional)<Input disabled={locked} value={name} onChange={e => setName(e.target.value)} /></label>
      <label className="block text-xs font-bold">Indicaciones<Input disabled={locked} value={notes} onChange={e => setNotes(e.target.value)} /></label>
      <Button type="button" data-testid="waiter-takeaway-save" disabled={!ready || busy || wrongCash || !cashSessionId || !items.length || (!pending && !catalogReady)} onClick={() => void submit()} className="w-full min-h-12">{busy ? 'Guardando...' : pending ? 'Reintentar envío' : 'Guardar pedido de mostrador'}</Button>
    </div>
  </section>;
}
