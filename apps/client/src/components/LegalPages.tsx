import { Link, useSearchParams } from 'react-router-dom'
import './LegalPages.css'
import SiteMasthead from './SiteMasthead'

// The legal pages (Paddle's domain check and Google Play's listing both read
// them). Rewritten for 1.0 (2026-12-06): the privacy policy says what the game
// collects today (anti-cheat, notifications, avatars, the Android app, the
// 30-day deletion), and the Terms say the alpha was reset once at 1.0. Keep
// them true when a feature changes what is collected or kept. Not legal advice:
// have a professional read them when the money gets real.

const EFFECTIVE_DATE = 'December 11, 2026'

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
                Talaran ("the Game") is an online game played in a web browser and in our Android app,
                operated by Nathan Wheatley, doing business as Talaran ("we", "us"). By creating an
                account or playing, you agree to these terms.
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
                Purchases are processed by Paddle, our merchant of record. Paddle's terms also apply
                to the payment itself, and Paddle will appear on your statement. Talers are not sold
                in the Android app; what you own works there as everywhere.
            </p>

            <h2>4. Changes to the Game</h2>
            <p>
                Talaran is actively developed. Features, balance, and content will change over
                time. Characters made during the alpha were reset once, when version 1.0 opened on
                December 11, 2026. We do not plan to reset characters or progress again; gameplay
                data may be adjusted where needed to correct errors, exploits, or rule breaking.
                Cosmetic purchases and Taler balances are kept across any such changes wherever
                reasonably possible, and were kept through the 1.0 reset.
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
                themselves are non-returnable: they are delivered instantly and permanently to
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
                This policy says what Talaran collects when you play, why, who else handles it, how
                long it is kept, and what you can do about it. Talaran is run by Nathan Wheatley,
                doing business as Talaran. Questions or requests: support@talaran.net. The short
                version: we collect what the Game needs to run and to stay fair, and we never sell
                your data or use it for advertising.
            </p>

            <h2>What we collect</h2>
            <p>
                <strong>Your account:</strong> your username, email address, and password (stored only
                as a one-way hash, never as you typed it), whether your email is confirmed, and when
                you joined and last signed in.
            </p>
            <p>
                <strong>Your profile:</strong> a profile picture, if you upload one (we crop it, resize
                it, and remove its hidden details such as camera and location data), and the choices
                you make about how your profile looks and what it shows.
            </p>
            <p>
                <strong>Your play:</strong> your character, skills, items, quests, gold, trades,
                shop sales, and the other records the Game keeps of what you do, including your
                place on the highscores.
            </p>
            <p>
                <strong>What you write:</strong> chat (public channels and whispers), messages to other
                players, forum and guild posts, answers to the Town Crier's polls, and your journal
                notes, which only you can read. When the language filter changes a word in public chat,
                we keep a record of what was typed, so staff can deal with repeated abuse.
            </p>
            <p>
                <strong>Your connection and device:</strong> your IP address and the country it places
                you in, your browser's description of itself, and a random code the Game stores in your
                browser to tell your devices apart. We record when and from where you sign in and how
                long you play. We use these to keep accounts secure, to stop one person running many
                accounts, and to catch ban evasion.
            </p>
            <p>
                <strong>How you play:</strong> the timing of your clicks and actions, summarized by the
                hour, and unusual patterns the Game notices. We use these only to spot automated play
                (bots), and staff review them before acting.
            </p>
            <p>
                <strong>Crash reports:</strong> if part of the Game fails in your browser, the error and
                where it happened are sent to us so we can fix it.
            </p>
            <p>
                <strong>Notifications:</strong> if you turn on notifications, your browser or phone gives
                us an address to send them to. Turning them off removes it.
            </p>
            <p>
                <strong>Purchases:</strong> if you buy Talers, Paddle, our merchant of record, collects
                your payment details. We never see your card number. We receive and keep the
                transaction reference, what was bought, and the buyer's country, for accounting and to
                prevent fraud.
            </p>
            <p>
                <strong>When you contact us:</strong> what you send us by email, and our replies.
            </p>

            <h2>Stored in your browser</h2>
            <p>
                The Game keeps a small amount of data in your browser: your sign-in token, the device
                code above, and your settings for that device (theme, chat size, sounds, map pins,
                where you left your journal, and the like). We use no advertising or tracking cookies.
            </p>

            <h2>The Android app</h2>
            <p>
                The Android app opens the same Game in Chrome, so it collects nothing the website does
                not. Android asks your permission before the app may show notifications.
            </p>

            <h2>How we use it</h2>
            <p>
                To run the Game and save your progress; to keep accounts secure; to keep play fair by
                preventing cheating, bots, and abuse; to credit your purchases; to moderate chat and the
                forum; and to email you about your account (confirming your address, resetting your
                password, and confirming a deletion request) and about the Game itself.
            </p>

            <h2>Who sees it</h2>
            <p>
                <strong>Other players</strong> see your username, your character and profile, your
                place on the highscores, what you write in public chat and on the forum, and what you
                send them. <strong>Staff</strong> can see account details and the security and
                anti-cheat records above when investigating reports, cheating, or rule breaking, and
                every staff action is logged.
            </p>
            <p>
                <strong>Service providers</strong> handle data for us and only to run the Game: our
                hosting provider (servers and storage), Cloudflare (network and protection from
                attacks), Resend (sending email), Paddle (payments), and the notification services of
                your browser or phone (such as Google, Apple, and Mozilla). We share data otherwise only
                if the law requires it.
            </p>

            <h2>How long we keep it</h2>
            <p>
                Your account and play records are kept while your account exists. IP addresses are
                cleared from the connection log after 90 days; play session records are deleted after
                90 days; hourly timing summaries after 180 days; other anti-cheat records after 30 to
                90 days. When you delete your account, your personal data is removed 30 days later, as
                set out on <Link to="/delete-account">Deleting your account</Link>. Purchase records are
                kept as accounting law requires, and moderation records are kept for the Game's
                security.
            </p>

            <h2>Children</h2>
            <p>
                Talaran is not meant for children under 13, and we do not knowingly hold their data.
                If you believe a child under 13 has an account, write to support@talaran.net and we
                will remove it.
            </p>

            <h2>Your rights</h2>
            <p>
                You can ask us for a copy of your data, to correct it, or to delete it, and you can
                object to how we use it. Delete your account yourself in the Game under Settings,
                Account, or write to support@talaran.net for anything else. Depending on where you
                live, you may also complain to your data protection authority.
            </p>

            <h2>Changes</h2>
            <p>
                If this policy changes in a way that matters, we will say so in the Game or on the news
                page before the change takes effect.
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
