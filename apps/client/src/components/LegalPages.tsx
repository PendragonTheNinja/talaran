import { Link, useSearchParams } from 'react-router-dom'
import './LegalPages.css'
import SiteMasthead from './SiteMasthead'

// Legal pages required for Paddle domain verification (docs/support-spec.md).
// DRAFTS — review before going live, and replace the placeholders:
//   Nathan Wheatley     — Nathan's legal name (Paddle prefers it for sole proprietors)
//   support@talaran.net  — e.g. support@talaran.net
// Not legal advice; have a professional review when the money gets real.

const EFFECTIVE_DATE = 'July 18, 2026'

function LegalShell({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <div className="legal-page">
            <SiteMasthead />
            <div className="legal-content">
                <h1>{title}</h1>
                <p className="legal-date">Effective {EFFECTIVE_DATE}</p>
                {children}
                <div className="legal-footer">
                    <Link to="/rules">Rules</Link>
                    <Link to="/terms">Terms of Service</Link>
                    <Link to="/refunds">Refund Policy</Link>
                    <Link to="/privacy">Privacy Policy</Link>
                </div>
            </div>
        </div>
    )
}

export function TermsPage() {
    return (
        <LegalShell title="Terms of Service">
            <p>
                Talaran ("the Game") is a browser game operated by Nathan Wheatley, doing business as
                Talaran ("we", "us"). By creating an account or playing, you agree to these terms.
                Questions: support@talaran.net.
            </p>

            <h2>1. Your account</h2>
            <p>
                You are responsible for your account and its security. You must provide accurate
                information and may not share, sell, or transfer accounts. We may suspend or close
                accounts that violate these terms, abuse other players, exploit bugs, or automate
                gameplay.
            </p>

            <h2>2. The Game and your content</h2>
            <p>
                The Game, including its art, text, code, and design, belongs to us. Content you post
                (chat, forum posts, shared palettes) remains yours, but you grant us a license to
                display it within the Game. Keep it civil; we may remove content that is abusive,
                illegal, or disruptive.
            </p>

            <h2>3. Talers (virtual currency)</h2>
            <p>
                Talaran is a game owned and operated by us. Talers are an in-game virtual currency
                purchasable with real money and spendable only on cosmetic and expressive items
                within the Game. Talers and everything bought with
                them: (a) have no real-world monetary value; (b) are not transferable between
                accounts or redeemable for cash; (c) are non-refundable once spent, except as
                described in our <Link to="/refunds">Refund Policy</Link> or required by law; and
                (d) may be revoked in cases of fraud, chargeback abuse, or violation of these terms.
                Purchases are processed by Paddle, our merchant of record — Paddle's terms also
                apply to the payment itself, and Paddle will appear on your statement.
            </p>

            <h2>4. Changes to the Game</h2>
            <p>
                Talaran is actively developed. Features, balance, and content will change over
                time. We do not plan to reset characters or progress; gameplay data may be adjusted
                where needed to correct errors, exploits, or rule breaking. Cosmetic purchases and
                Taler balances will be preserved across any such changes wherever reasonably possible.
            </p>

            <h2>5. Disclaimers</h2>
            <p>
                The Game is provided "as is" without warranties of any kind. To the fullest extent
                permitted by law, we are not liable for indirect or consequential damages, and our
                total liability is limited to the amount you paid us in the twelve months before a
                claim.
            </p>

            <h2>6. Changes</h2>
            <p>
                We may update these terms; material changes will be announced in the Game or on our
                news page. Continued play after changes take effect means you accept them.
            </p>
        </LegalShell>
    )
}

export function RefundPage() {
    return (
        <LegalShell title="Refund Policy">
            <p>
                We want supporters to feel good about supporting Talaran. This policy covers
                purchases of Talers, our cosmetic-only virtual currency. Payments are processed by
                Paddle, our merchant of record.
            </p>

            <h2>Unspent Talers</h2>
            <p>
                If you purchased Talers and have not spent them, contact us at support@talaran.net
                within 14 days of purchase and we will arrange a refund of that purchase through
                Paddle.
            </p>

            <h2>Spent Talers</h2>
            <p>
                Talers that have been spent on cosmetic items are non-refundable, and the items
                themselves are non-returnable — they are delivered instantly and permanently to
                your account. Where local consumer law grants additional rights, those rights are
                unaffected.
            </p>

            <h2>Problems and mistakes</h2>
            <p>
                Charged twice, credited the wrong amount, or bought the wrong tier by accident?
                Write to support@talaran.net with the email you used at checkout and we will make it
                right. Refund requests can also be raised directly with Paddle via the receipt
                email they send you.
            </p>
        </LegalShell>
    )
}

export function PrivacyPage() {
    return (
        <LegalShell title="Privacy Policy">
            <p>
                This policy describes what Talaran (Nathan Wheatley) collects and why. Short version:
                we collect what the Game needs to run, and we don't sell your data. Contact:
                support@talaran.net.
            </p>

            <h2>What we collect</h2>
            <p>
                <strong>Account data:</strong> username, email address, and a hashed password.{' '}
                <strong>Gameplay data:</strong> your characters, progress, inventory, chat and forum
                messages, and settings. <strong>Technical data:</strong> IP address and browser
                information in server logs, used for security, abuse prevention, and bot detection.{' '}
                <strong>Purchase data:</strong> if you buy Talers, our payment processor Paddle (as
                merchant of record) collects your payment details — we never see your card number.
                We receive and store the transaction reference, the tier purchased, and the buyer
                country for accounting and fraud prevention.
            </p>

            <h2>How we use it</h2>
            <p>
                To operate the Game, keep accounts secure, prevent cheating and abuse, credit
                purchases, and communicate service information. We do not sell personal data or use
                it for third-party advertising.
            </p>

            <h2>Storage and sharing</h2>
            <p>
                Data is stored on servers operated by our hosting providers. We share data only
                with service providers necessary to run the Game (hosting, DDoS protection, and
                Paddle for payments), or if required by law. The Game stores a small amount of
                local data in your browser (such as your session token and theme preference).
            </p>

            <h2>Your choices</h2>
            <p>
                You can delete your account yourself in the game, under Settings, Account, or ask by
                emailing support@talaran.net; <Link to="/delete-account">Deleting your account</Link> says
                what is removed and what is kept. You can request a copy of your data the same way.
            </p>
        </LegalShell>
    )
}

/**
 * How to delete an account, and what deleting does (Google Play's account
 * deletion policy asks for a web page; server services/accountDeletion.ts).
 * DeleteAccountSetting.tsx sends a player here with ?done=1 once it is done.
 */
export function DeleteAccountPage() {
    const [params] = useSearchParams()
    const done = params.get('done') === '1'
    return (
        <LegalShell title="Deleting Your Account">
            {done && (
                <p className="legal-done">
                    <strong>Your account is locked and will be deleted in 30 days.</strong> You have been
                    signed out everywhere, and an email confirming it is on its way. Changed your mind? Write
                    to support@talaran.net from your account's email address before then. Thank you for the
                    time you spent in Talaran.
                </p>
            )}

            <h2>How to delete your account</h2>
            <p>
                Sign in, open <strong>Settings</strong>, then the <strong>Account</strong> tab, and choose{' '}
                <strong>Delete my account</strong>. You will be asked for your password, to type your
                character's name, and to confirm twice. It works the same on the website and in the
                Android app.
            </p>
            <p>
                Your account is locked at once: you are signed out everywhere and cannot sign in again.
                It is deleted <strong>30 days</strong> later. Until then, if you change your mind, write to
                support@talaran.net from the email address on the account and it will be restored as it
                was. After 30 days it cannot be undone.
            </p>
            <p>
                If you cannot sign in, email <strong>support@talaran.net</strong> from the address on your
                account, with your character's name, and it will be deleted for you within 30 days.
            </p>

            <h2>What is removed</h2>
            <p>
                Your email address, password, and avatar; your friends and ignore lists; the record of the
                devices and internet addresses you played from; your behavior and anti-cheat logs; your
                inbox, journal notes, and past names; and your notification subscriptions. They are
                removed when the 30 days are up.
            </p>

            <h2>What is kept</h2>
            <p>
                Your character's game records (skills, items, highscores, museum gifts, and the like) stay
                in the world under the name <strong>Departed</strong> followed by a number, with nothing
                that links them to you. Chat lines, forum posts, and messages you sent to others stay under
                that name. Purchase and Taler records are kept as the law requires for accounting, and
                moderation records are kept for the game's security. Talers left in the account are lost.
            </p>
        </LegalShell>
    )
}
