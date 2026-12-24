import { useState } from "react";
import { Share2 } from "lucide-react";

import type { HookEvent } from "../lib/types";
import { ShareDialog } from "./ShareDialog";

export function ShareButton({ slug, event }: { slug: string; event: HookEvent }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Create a read-only link to this request"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-raised"
      >
        <Share2 size={13} />
        Share
      </button>
      {open && <ShareDialog slug={slug} event={event} onClose={() => setOpen(false)} />}
    </>
  );
}