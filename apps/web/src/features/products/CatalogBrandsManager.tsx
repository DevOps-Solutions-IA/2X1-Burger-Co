'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetch } from '@/lib/api';
import type { CatalogBrandRecord } from '@/lib/catalog-product-brands';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export const catalogBrandsQueryKey = ['catalog-brands'] as const;
export function useCatalogBrands() {
  return useQuery({ queryKey: catalogBrandsQueryKey,
    queryFn: () => apiFetch<CatalogBrandRecord[]>('/catalog-brands'), staleTime: 15000 });
}
export function CatalogBrandsManager() {
  const { user } = useAuth();
  const canWrite = Boolean(user?.roles.some(role => ['admin','inventory'].includes(role)));
  const query = useCatalogBrands();
  const client = useQueryClient();
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string; revision: number } | null>(null);
  const save = useMutation({
    mutationFn: (command: { id?: string; name?: string; isActive?: boolean; expectedRevision?: number }) =>
      apiFetch<CatalogBrandRecord>(command.id ? '/catalog-brands/' + encodeURIComponent(command.id) : '/catalog-brands', {
        method: command.id ? 'PATCH' : 'POST',
        body: JSON.stringify({ name: command.name, isActive: command.isActive, expectedRevision: command.expectedRevision }),
      }),
    onSuccess: async () => {
      setNewName(''); setEditing(null);
      await Promise.all([client.invalidateQueries({queryKey: catalogBrandsQueryKey}), client.invalidateQueries({queryKey: ['products']})]);
    },
  });
  if (!canWrite) return null;
  return <section id="marcas" aria-label="Administrar marcas" className="scroll-mt-4 rounded-xl border border-stone-200 bg-white p-4 space-y-3">
    <h2 className="font-extrabold text-ink">Marcas del catálogo</h2>
    <p className="text-xs text-stone-600">Crea, edita o desactiva marcas. Las asignaciones y el historial de los productos se conservan. Las cinco marcas originales permanecen activas.</p>
    <div className="flex flex-wrap items-center gap-2">
      <Input aria-label="Nombre de nueva marca" value={newName} maxLength={80} onChange={event => setNewName(event.target.value)} placeholder="Nueva marca" />
      <Button type="button" disabled={!newName.trim() || save.isPending || query.isError || !query.data} onClick={() => save.mutate({name:newName})}>Crear marca</Button>
    </div>
    {query.isError ? <p role="alert">No se pudieron cargar las marcas. <Button type="button" variant="secondary" onClick={() => void query.refetch()}>Reintentar</Button></p> : null}
    {save.isError ? <p role="alert" className="text-sm text-danger">{save.error instanceof Error ? save.error.message : 'No se pudo guardar la marca.'}</p> : null}
    {query.isPending ? <p className="text-sm">Cargando marcas…</p> : null}
    <div className="divide-y divide-stone-100">
      {(query.data ?? []).map(row => <div key={row.id} className="flex flex-wrap items-center gap-2 py-2">
        {editing?.id === row.id ? <>
          <Input aria-label="Editar nombre de marca" value={editing.name} maxLength={80} onChange={event => setEditing({...editing,name:event.target.value})}/>
          <Button type="button" disabled={!editing.name.trim() || save.isPending} onClick={() => save.mutate({id:row.id,name:editing.name,expectedRevision:editing.revision})}>Guardar</Button>
          <Button type="button" variant="secondary" onClick={() => setEditing(null)}>Cancelar</Button>
        </> : <>
          <span className="flex-1 text-sm font-medium">{row.name}</span>
          <span className="text-xs text-stone-500">{row.isActive ? 'Activa' : 'Inactiva'}</span>
          <Button type="button" variant="secondary" size="sm" disabled={save.isPending} onClick={() => setEditing({id:row.id,name:row.name,revision:row.revision})}>Editar</Button>
          {!row.legacyBrand ? <Button type="button" variant="secondary" size="sm" disabled={save.isPending} onClick={() => save.mutate({id:row.id,isActive:!row.isActive,expectedRevision:row.revision})}>{row.isActive ? 'Desactivar' : 'Reactivar'}</Button> : null}
        </>}
      </div>)}
    </div>
  </section>;
}
