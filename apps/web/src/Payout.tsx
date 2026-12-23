import { useEffect, useState } from "react";
import { api, ApiError, cachedGet } from "./api";
import { useApp } from "./App";

export interface Bank { code: string; name: string; type?: "bank" | "mobile_money" }
export interface PayoutTo { bankCode: string; accountNo: string }

/** Where this person can be paid: banks in Nigeria; mobile money and banks in Ghana. */
export function useBanks(wanted: boolean) {
  const [banks, setBanks] = useState<Bank[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (wanted && !banks) cachedGet<Bank[]>("/v1/wallet/banks").then(setBanks).catch((e) => setError((e as ApiError).problem?.title ?? "Couldn't load banks"));
  }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  return { banks, error };
}

/** The number is complete enough to look up. */
export function accountReady(country: string, bank: Bank | undefined, no: string) {
  if (!bank) return false;
  if (country !== "GH") return no.length === 10;
  return bank.type === "mobile_money" ? /^0\d{9}$/.test(no) : no.length >= 8 && no.length <= 16;
}

/** Ask the bank or mobile network whose account it is once the number is complete, so the name shows before sending. */
export function usePayoutName(banks: Bank[] | null, to: PayoutTo) {
  const country = useApp().me?.country.code ?? "NG";
  const key = `${to.bankCode}:${to.accountNo}`, ready = accountReady(country, banks?.find((b) => b.code === to.bankCode), to.accountNo);
  const [found, setFound] = useState<{ key: string; accountName?: string; matchesYou?: boolean; error?: string } | null>(null);
  useEffect(() => {
    if (!ready) return;
    // Ghana's bank account numbers have no fixed length, so wait until the typing stops.
    const t = setTimeout(() => {
      api<{ accountName: string; matchesYou: boolean }>("POST", "/v1/wallet/resolve-account", to)
        .then((r) => setFound({ key, ...r }))
        .catch((e) => setFound({ key, error: (e as ApiError).problem?.title ?? "Couldn't find that account" }));
    }, country === "GH" ? 600 : 0);
    return () => clearTimeout(t);
  }, [key, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ready, looked: ready && found?.key === key ? found : null };
}

/** Bank (or mobile money network) and number. */
export function PayoutFields({ banks, value, onChange }: { banks: Bank[] | null; value: PayoutTo; onChange: (v: PayoutTo) => void }) {
  const gh = useApp().me?.country.code === "GH";
  const momo = banks?.find((b) => b.code === value.bankCode)?.type === "mobile_money";
  const group = (type: Bank["type"]) => banks?.filter((b) => (b.type ?? "bank") === type).map((b) => <option key={b.code + b.name} value={b.code}>{b.name}</option>);
  return (
    <>
      <label className="field"><span>{gh ? "Mobile money or bank" : "Bank"}</span>
        <select className="input" value={value.bankCode} onChange={(e) => onChange({ ...value, bankCode: e.target.value })} required>
          <option value="">{!banks ? "Loading…" : gh ? "Choose where to get paid" : "Choose your bank"}</option>
          {gh ? <><optgroup label="Mobile money">{group("mobile_money")}</optgroup><optgroup label="Banks">{group("bank")}</optgroup></> : group("bank")}
        </select>
      </label>
      <label className="field"><span>{momo ? "Mobile money number" : gh ? "Account number" : "Account number (10 digits)"}</span>
        <input className="input mono" inputMode="numeric" maxLength={gh && !momo ? 16 : 10} placeholder={momo ? "0241234567" : undefined} value={value.accountNo}
          onChange={(e) => onChange({ ...value, accountNo: e.target.value.replace(/\D/g, "") })} required />
      </label>
    </>
  );
}
