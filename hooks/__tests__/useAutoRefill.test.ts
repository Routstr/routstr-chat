import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  payWithNWC: vi.fn(async (..._: unknown[]) => ({ success: true })),
}));

// one render: effects run at once, each context holds what the test put in it
vi.mock("react", () => ({
  createContext: (value: unknown) => ({ value }),
  useContext: (context: { value: unknown }) => context.value,
  useCallback: (fn: unknown) => fn,
  useEffect: (effect: () => void) => void effect(),
  useRef: (current: unknown) => ({ current }),
}));
vi.mock("@/utils/storageUtils", async (actual) => ({
  ...(await actual<object>()),
  loadAutoRefillNWCSettings: () => ({ enabled: true, threshold: 50, amount: 100 }),
  updateNWCLastRefillTime: vi.fn(),
}));
vi.mock("@/lib/nwcPayment", () => ({
  isNWCConnected: async () => true,
  payWithNWC: state.payWithNWC,
}));
vi.mock("@/features/session/owned", async (actual) => ({
  ...(await actual<object>()),
  currentOwner: () => "alice",
}));
vi.mock("@/features/wallet/hooks/purseBridge", async (actual) => ({
  ...(await actual<object>()),
  listMint: vi.fn(async () => undefined),
}));
vi.mock("sonner", () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }));

import { AcceptedMintsContext, PurseContext } from "@/features/wallet/view";
import { useAutoRefill } from "../useAutoRefill";

// one tab here: the refill lock is always free (Node before 24 has no Web Locks)
if (!navigator.locks)
  Object.defineProperty(navigator, "locks", { value: { request: (_name: string, _o: object, run: (lock: object) => unknown) => run({}) } });

/** one render of the app part that mounts auto-refill */
function App({ balance }: { balance: number }) {
  useAutoRefill({ balance, isWalletLoaded: true });
  return null;
}

it("refills at a mint the provider takes for that amount, as Add does", async () => {
  const accepted = vi.fn((_sats: number) => ["https://takes.mint"]);
  (AcceptedMintsContext as unknown as { value: unknown }).value = accepted;
  const from = { balances: async () => ({}) };
  (PurseContext as unknown as { value: unknown }).value = () => from;

  App({ balance: 10 });
  await vi.waitFor(() => expect(state.payWithNWC).toHaveBeenCalled());
  expect(accepted).toHaveBeenCalledWith(100);
  expect(state.payWithNWC.mock.calls[0].slice(0, 3)).toEqual([100, "https://takes.mint", from]);
});

it("starts the cooldown once the invoice is made, so a refill whose answer is lost is not paid again", async () => {
  const { updateNWCLastRefillTime } = await import("@/utils/storageUtils");
  const stamp = vi.mocked(updateNWCLastRefillTime);
  stamp.mockClear();
  state.payWithNWC.mockClear();
  // the invoice is made, then the wallet's answer never comes
  state.payWithNWC.mockImplementationOnce(async (...args: unknown[]) => {
    (args[3] as { onInvoiceCreated: () => void }).onInvoiceCreated();
    return { success: false };
  });
  (AcceptedMintsContext as unknown as { value: unknown }).value = () => [];
  (PurseContext as unknown as { value: unknown }).value = () => ({ balances: async () => ({}) });

  App({ balance: 10 });
  await vi.waitFor(() => expect(state.payWithNWC).toHaveBeenCalled());
  expect(stamp).toHaveBeenCalledTimes(1);
});
