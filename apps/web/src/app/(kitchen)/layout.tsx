export default function KitchenLayout({ children }: { children: React.ReactNode }) {
  return <div className="kitchen-viewport h-dvh overflow-y-auto overscroll-contain bg-black">{children}</div>;
}
