import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { PublicFrame } from "./Profile";

/**
 * Terms of Service and Privacy Policy. Plain-language drafts that describe what the app actually does; a lawyer must
 * review them before launch. Until the server says LEGAL_REVIEWED=true, both pages carry a "draft" notice.
 * Company details (name, RC number, address, privacy contact) come from the server's settings.
 */
interface Legal {
  reviewed: boolean; company: string | null; rcNumber: string | null; address: string | null; privacyEmail: string | null; updated: string | null;
  supportWhatsapp: string; fees: { employerPct: number; workerPct: number };
}

function useLegal() {
  const [l, setL] = useState<Legal | null>(null);
  useEffect(() => { api<Legal>("GET", "/v1/public/legal").then(setL).catch(() => setL(null)); }, []);
  return l;
}

function LegalPage({ title, l, children }: { title: string; l: Legal | null; children: ReactNode }) {
  useEffect(() => { document.title = `${title} · Hourpay`; }, [title]);
  const who = l?.company ? `${l.company}${l.rcNumber ? ` (RC ${l.rcNumber})` : ""}` : "Hourpay";
  return (
    <PublicFrame cta="Get started">
      <article className="legal stack">
        <h1>{title}</h1>
        <p className="small muted">{l?.updated ? `Last updated ${new Date(l.updated).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric" })}. ` : ""}{l?.company ? <>Hourpay is run by {who}{l.address ? `, ${l.address}` : ""}.</> : null}</p>
        {l && !l.reviewed && <p className="banner warn small"><b>Draft.</b> This page is being reviewed and may change before Hourpay opens to everyone.</p>}
        {children}
        <p className="small muted">Questions: WhatsApp <a href={`https://wa.me/${(l?.supportWhatsapp ?? "").replace(/\D/g, "")}`}>{l?.supportWhatsapp}</a>{l?.privacyEmail ? <> or email <a href={`mailto:${l.privacyEmail}`}>{l.privacyEmail}</a></> : null}.
          {" "}See also our <Link to={title === "Privacy Policy" ? "/terms" : "/privacy"}>{title === "Privacy Policy" ? "Terms of Service" : "Privacy Policy"}</Link>.</p>
      </article>
    </PublicFrame>
  );
}

export function TermsPage() {
  const l = useLegal();
  const hirerFee = l?.fees.employerPct ?? 10, workerFee = l?.fees.workerPct ?? 5;
  return (
    <LegalPage title="Terms of Service" l={l}>
      <p>These terms are the agreement between you and Hourpay when you use the Hourpay app or website to find work, hire people, learn a skill or get vetted. By creating an account you accept them.</p>

      <h2>1. Who can use Hourpay</h2>
      <p>You must be 18 or older and able to enter a contract in Nigeria. One person, one account. You sign in with your own phone number and keep it secure; you are responsible for what happens on your account.</p>

      <h2>2. Verification</h2>
      <p>To work or hire you verify your identity: your NIN and a face check (Level 1), then your address and a bank account in your own name (Level 2), then two guarantors who know you (Level 3, "Verified+"). Some jobs, such as childcare, caregiving, home cleaning, driving, security and home tutoring, are open only to Verified+ workers. We may ask for a fresh face check before large withdrawals or when something looks unusual. Giving false details, or using someone else's identity, ends your account.</p>

      <h2>3. What Hourpay is</h2>
      <p>Hourpay is a marketplace. Hirers post jobs; workers offer, accept or counter; the two agree the rate. Hourpay is not the employer of workers and does not direct how the work is done. Workers are independent and responsible for their own taxes. Hirers are responsible for a safe place of work and for describing the job honestly.</p>

      <h2>4. Money, escrow and fees</h2>
      <ul>
        <li>When a hirer pays through the app, the money is held by Hourpay (escrow) before work starts and released to the worker's wallet when the hours are approved.</li>
        <li>The worker clocks in and out in the app. Hours are paid as approved by the hirer, or automatically after the waiting time shown on the job if the hirer doesn't respond or raise a dispute.</li>
        <li>Fees: the hirer pays a service fee of {hirerFee}% on top of the pay; {workerFee}% is taken from the worker's pay. The fees for a job are the ones shown when it was posted.</li>
        <li>Cash or transfer jobs: the hirer pays the worker directly and pays the service fee in the app; the worker owes Hourpay their {workerFee}% and pays it from their wallet or by transfer. Unpaid fees can limit your account.</li>
        <li>Unused escrow (for example, places nobody took) goes back to the hirer's wallet. You can withdraw your wallet balance to a bank account in your own name.</li>
        <li>Never pay a worker or hirer outside the app for a job found on Hourpay unless the job was posted as cash or transfer. A job that asks workers to pay a fee to get the job is not allowed: report it.</li>
      </ul>

      <h2>5. Disputes</h2>
      <p>If a hirer disagrees with the hours, they raise a dispute before the hours are approved. The pay stays held while Hourpay looks at the clock-in and clock-out records, messages and anything both sides send, and decides what is paid. Hourpay's decision on a dispute is final within the app; it does not take away any rights you have under the law.</p>

      <h2>6. Cancellations and no-shows</h2>
      <p>Cancel as early as you can, in the app. Repeated late cancellations or no-shows lower your Trust Score and can lead to fewer jobs or a suspension.</p>

      <h2>7. Safety</h2>
      <p>The app has an SOS button, a "leave safely" option, a Door Handshake to confirm the right person has arrived, and live tracking you can share with people you trust. These help, but they are not an emergency service: if you are in danger, call 112 first. Hourpay may share information with the police or emergency services when someone's safety is at risk.</p>

      <h2>8. Skills tests, Vetted badges and training</h2>
      <p>A Vetted badge means the person passed Hourpay's online test and, for hands-on trades, a practical at a partner centre, at the time shown. It lasts two years. It is not a licence or a guarantee of future work. Cheating, or sharing test questions, removes the badge. Courses are run by partner training centres; Hourpay takes a commission and is not the school.</p>

      <h2>9. Reviews and content</h2>
      <p>Reviews must be honest and about the job. You keep the rights to what you upload (photos, portfolio, messages) and allow Hourpay to show it in the app and on your public profile to run the service. We remove content that is false, abusive, discriminatory or illegal.</p>

      <h2>10. Things you must not do</h2>
      <p>Scams, fake jobs or reviews, harassment, discrimination, asking for or offering sex work, carrying illegal goods, sharing someone's private details, getting around fees, or trying to break or overload the app.</p>

      <h2>11. Suspension and closing your account</h2>
      <p>We can suspend or close an account that breaks these terms or puts people at risk, and we tell you why unless the law or someone's safety stops us. Money owed to you is still paid out, less fees owed. You can close your account by contacting support.</p>

      <h2>12. Liability</h2>
      <p>Hourpay provides the app "as is". We are not responsible for the quality of work, for what happens at a job, or for losses caused by users, except where the law says we are or where we were careless. Nothing in these terms limits liability that the law does not allow to be limited.</p>

      <h2>13. Changes and law</h2>
      <p>We will tell you in the app before important changes take effect. These terms are governed by the laws of the Federal Republic of Nigeria, and the courts of Lagos State have jurisdiction.</p>
    </LegalPage>
  );
}

export function PrivacyPage() {
  const l = useLegal();
  return (
    <LegalPage title="Privacy Policy" l={l}>
      <p>This policy explains what personal data Hourpay collects, why, who we share it with and your rights under the Nigeria Data Protection Act 2023. Hourpay is the data controller.</p>

      <h2>1. What we collect</h2>
      <ul>
        <li><b>Account:</b> your phone number, name, profile photo, skills, rates, portfolio and the device you use (to keep your account secure).</li>
        <li><b>Identity:</b> your NIN and the name and photo on it (checked with our identity provider), and camera images taken during face checks. We keep your NIN encrypted; staff see only the last 4 digits.</li>
        <li><b>Level 2 and 3:</b> your home address (never shown to anyone), the bank account you add (checked with your bank for the account name), and your guarantors' names and phone numbers.</li>
        <li><b>Location:</b> a rough location (about 100 m) to show nearby jobs and workers; your location when you clock in, to confirm you're at the job; and, during a shift, your live location if you share tracking with your safety contacts or press SOS.</li>
        <li><b>Work and money:</b> jobs, offers, hours, payments, withdrawals, reviews, messages with other users, and support chats on WhatsApp.</li>
        <li><b>Tests:</b> your answers and results in skills tests and practical assessments.</li>
      </ul>

      <h2>2. Why we use it</h2>
      <p>To run the marketplace (matching, bookings, payments), to verify who people are and keep them safe, to prevent fraud and meet our legal duties, to support you, and, if you agree, to send you job alerts and news. We rely on our contract with you, our legal obligations, our legitimate interest in a safe service, and your consent where we ask for it.</p>

      <h2>3. Who sees it</h2>
      <ul>
        <li><b>Other users</b> see your public profile: name, photo, skills, verification level, Vetted badges, Trust Score and reviews. Your phone number and exact address are shared only for a confirmed booking, and calls can go through a masked number.</li>
        <li><b>Service providers</b> who work for us under contract: payment providers (Paystack, Flutterwave) for money in and out; our identity provider for NIN and face checks; SMS and WhatsApp providers for codes and messages; email and push-notification services; cloud hosting; and Anthropic's Claude to write skills-test questions and job-description drafts (we don't send your identity details to it).</li>
        <li><b>Partner centres</b> see the details needed for your training or practical assessment.</li>
        <li><b>Authorities</b> when the law requires it, or to protect someone's life or safety.</li>
      </ul>
      <p>We don't sell your personal data. Some providers may process data outside Nigeria; when they do, we use safeguards the Act requires.</p>

      <h2>4. How long we keep it</h2>
      <p>Face-check records: 30 days, or 90 if you choose (we don't keep the camera images after the check). Financial records: as long as the law requires. Account data: while your account is open, then deleted or anonymised within a reasonable time unless we must keep it for a dispute, fraud or legal reason.</p>

      <h2>5. Your rights</h2>
      <p>You can ask to see, correct or delete your data, to get a copy, to object to or limit how we use it, and to withdraw consent (for example to marketing, in My Profile → Notifications). Contact us using the details below; we answer within the time the law sets. You can also complain to the Nigeria Data Protection Commission (NDPC).</p>

      <h2>6. Security</h2>
      <p>We encrypt data in transit, encrypt your NIN at rest, limit staff access to what their job needs, record staff actions in an audit log, and ask for face checks before sensitive actions. No system is perfect: if a breach puts you at risk, we will tell you and the NDPC as the law requires.</p>

      <h2>7. Children</h2>
      <p>Hourpay is for people 18 and over. Childcare jobs involve children, but children don't use Hourpay and we don't collect their data beyond what a hirer writes in a job.</p>
    </LegalPage>
  );
}
