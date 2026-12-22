"use client";

import React from "react";
import { renderCompanyIcon } from "@/components/v2/picker/display";
import { Icon } from "../icons";
import { shortModelName } from "../format";
import { makerOf, type Row } from "./catalog";

export const askAll = (n: number) => (n === 2 ? "Ask both" : `Ask all ${n}`);

/** The models each message is asked, together at the foot of the card
 *  however far apart they stand in the list: go to one, or take it out. */
export default function Asked({ rows, onGo, onDrop }: { rows: Row[]; onGo: (r: Row) => void; onDrop: (r: Row) => void }) {
  return (
    // the search keeps the keys
    <div className="mp-asked" role="group" aria-label={`Asking ${rows.length} models`} onPointerDown={(e) => e.preventDefault()}>
      {rows.map((r) => {
        const name = shortModelName(r.model.name, r.model.id);
        return (
          <span key={r.model.id} className="as-m">
            <button className="as-go" type="button" aria-label={`Show ${name}`} onClick={() => onGo(r)}>
              {renderCompanyIcon(makerOf(r.model), "co-ico")}
              <span>{name}</span>
            </button>
            <button className="as-x" type="button" aria-label={`Stop asking ${name}`} onClick={() => onDrop(r)}>
              <Icon name="close" size={12} />
            </button>
          </span>
        );
      })}
    </div>
  );
}
