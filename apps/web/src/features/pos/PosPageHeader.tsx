'use client';

import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SectionTitle } from '@/components/ui/section-title';

type PosPageHeaderProps = {
  hasActiveOrder: boolean;
  hasDraft: boolean;
  onNewOrder: () => void;
  mobileCartAction?: ReactNode;
};

export function PosPageHeader({
  hasActiveOrder,
  hasDraft,
  onNewOrder,
  mobileCartAction,
}: PosPageHeaderProps) {
  return (
    <div className="contents max-sm:[&_header]:gap-2 max-sm:[&_h1]:mt-1 max-sm:[&_h1]:text-[1.35rem] max-sm:[&_header>div:first-child>p]:sr-only max-[360px]:[&_button]:min-w-0 max-[360px]:[&_button]:flex-1 max-[360px]:[&_button]:px-2 max-[360px]:[&_button]:text-xs">
      <SectionTitle
        eyebrow="Venta en marcha"
        title="POS — 2X1 Burger Co"
        description="Abrí, atendé y cobrá pedidos sin salir de esta pantalla."
        status={
          <Badge tone={hasActiveOrder ? 'info' : 'success'}>{hasActiveOrder ? 'Pedido en curso' : 'Nueva comanda'}</Badge>
        }
        actions={
          <>
            <Button
              type="button"
              variant={hasActiveOrder || hasDraft ? 'secondary' : 'default'}
              onClick={onNewOrder}
            >
              Nueva comanda
            </Button>
            {mobileCartAction}
          </>
        }
      />
    </div>
  );
}
