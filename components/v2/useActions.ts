import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { useOpenChat } from "./openChat";
import { useCatalogService } from "@/features/catalog/view";
import { useHistory } from "@/features/history/view";
import { editedOf, questionOf, useAccountChat, type AccountChatView, type ChatModel } from "@/features/chat/view";
import type { Model } from "@/types/models";
import type { Choice } from "./pick";
import { chatModelOf, useChatModel } from "./useChatModel";
import { pictureOf } from "./picker/catalog";
import { useDraft, usePicture, useUi } from "./ui";

type Chat = AccountChatView["chat"];

/* Starts a turn through the signed-in account's chat. Signed out, the
   composer turns to sign in. A turn that cannot start says why. */
function useStart() {
  const account = useAccountChat();
  const catalog = useCatalogService();
  const { model, chosen, priced, others, models } = useChatModel();
  const { setFace, setPicker } = useUi();
  const [picture] = usePicture();
  return useCallback(
    async (turn: (chat: Chat, ...models: ChatModel[]) => Promise<unknown>, only?: string): Promise<boolean> => {
      if (!account) {
        setFace("auth");
        return false;
      }
      // none chosen, or the one chosen gone from the list: choose one, as Send asks
      if (!model) {
        setPicker(true);
        return false;
      }
      // the reply cap fits the smallest room any node lists, wherever the send ends up
      const asked = (m: Model, choice: Choice | null, listed: Model): ChatModel => ({
        ...chatModelOf(m, choice, catalog?.routes(m.id) ?? [], listed),
        room: catalog?.rooms()[m.id],
        picture: pictureOf(listed, picture),
      });
      const all = [{ model, choice: chosen, priced: priced ?? model }, ...others];
      // one model of a question asked of several: the one you tried again, as the list has it
      const listed = only && models.find((m) => m.id === only);
      const one = only && (all.find((a) => a.model.id === only) ?? (listed ? { model: listed, choice: null, priced: listed } : undefined));
      if (only && !one) {
        toast.error("That model is no longer listed.");
        return false;
      }
      const ask = one ? [one] : all;
      try {
        await turn(account.chat, ...ask.map((a) => asked(a.model, a.choice, a.priced)));
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
        return false;
      }
    },
    [account, model, chosen, priced, others, models, catalog, setFace, setPicker, picture]
  );
}

/* The composer's send: what you wrote stays in the box until the question is
   in. Only the composer reads the draft, so a key press re-renders nothing else. */
export function useSend() {
  const start = useStart();
  const { id: activeConversationId, current: getActiveConversationId, open: loadConversation } = useOpenChat();
  const draft = useDraft();
  // a new chat has no id to claim until its question is in: a second Enter waits
  const sending = useRef(false);

  return useCallback(async () => {
    const { text, attachments, rev } = draft;
    if ((!text.trim() && !attachments.length) || sending.current) return;
    const id = activeConversationId ?? String(Date.now());
    sending.current = true;
    const sent = await start((chat, ...models) => chat.send(id, questionOf(text, attachments), ...models)).finally(() => {
      sending.current = false;
    });
    if (!sent) return;
    draft.clear(rev);
    // a new chat opens once its question is in, unless you went elsewhere meanwhile
    if (getActiveConversationId() === null) loadConversation(id);
  }, [draft, activeConversationId, start, getActiveConversationId, loadConversation]);
}

/* Retry and edit on the thread's turns. */
export function useTurnActions() {
  const start = useStart();
  const history = useHistory();
  const { id: activeConversationId } = useOpenChat();

  // `model`: tried again with that one, as a column of a question asked of several is
  const retry = useCallback(
    (index: number, model?: string) => {
      if (activeConversationId) void start((chat, m) => chat.retry(activeConversationId, index, m), model);
    },
    [activeConversationId, start]
  );

  // the edit box closes once the new version is in
  const saveEdit = useCallback(
    async (index: number, text: string, close: () => void) => {
      const question = activeConversationId ? history?.branch(activeConversationId)[index] : undefined;
      if (!activeConversationId || !question) return;
      const sent = await start((chat, ...models) => chat.edit(activeConversationId, index, editedOf(question.content, text), ...models));
      if (sent) close();
    },
    [activeConversationId, history, start]
  );

  return { retry, saveEdit };
}
