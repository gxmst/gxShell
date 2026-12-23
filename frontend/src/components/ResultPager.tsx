import { ChevronLeft, ChevronRight } from "lucide-react";
import { t } from "../i18n";
import "./result-pager.css";

export function ResultPager({ locale, first, pageSize, total, onPage }: {
  locale: string;
  first: number;
  pageSize: number;
  total: number;
  onPage: (offset: -1 | 1) => void;
}) {
  const end = Math.min(first + pageSize, total);
  return (
    <div className="result-pager">
      <span role="status">{total ? `${first + 1}–${end} / ${total}` : "0"}</span>
      {total > pageSize && <>
        <button type="button" title={t(locale, "resultPrev")} disabled={first === 0} onClick={() => onPage(-1)}>
          <ChevronLeft size={15} />
        </button>
        <button type="button" title={t(locale, "resultNext")} disabled={end === total} onClick={() => onPage(1)}>
          <ChevronRight size={15} />
        </button>
      </>}
    </div>
  );
}
