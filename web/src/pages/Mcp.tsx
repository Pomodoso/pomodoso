import { Link } from 'react-router-dom';
import { MCP_EXAMPLES } from '../lib/mcp-examples.ts';
import { MCP_FREE_LIMIT, MCP_LAUNCHED, MCP_REMOTE_URL, MCP_TIMER_LAUNCHED } from '../lib/mcp-launch.ts';
import { Seo } from '../seo.tsx';

export default function Mcp() {
  return (
    <main className="mx-auto min-h-screen max-w-3xl px-6 py-16 text-neutral-200">
      <Link to="/" className="text-sm font-semibold text-neutral-400 hover:text-white">← Pomodoso</Link>
      <h1 className="mt-6 text-4xl font-extrabold tracking-tight text-white">Pomodoso MCP</h1>
      {!MCP_LAUNCHED ? <p className="mt-4 text-neutral-400">Agent connections aren’t available yet.</p> : <>
        <Seo title="Pomodoso MCP — Connect an AI agent" description="Connect a compatible AI client to your Pomodoso account to manage tasks, log focus time and read progress." path="/mcp" />
        <p className="mt-4 max-w-xl leading-relaxed text-neutral-300">Use the Model Context Protocol (MCP) to let your AI client manage tasks, log focus time in increments, and look up progress in your Pomodoso account.</p>
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <section aria-labelledby="mcp-remote-title" className="min-w-0 rounded-xl border border-neutral-700 bg-neutral-900 p-5">
            <h2 id="mcp-remote-title" className="text-lg font-bold text-white">Remote connection</h2>
            <p className="mt-2 text-sm text-neutral-300">In a client that supports Streamable HTTP and OAuth, add this server URL. Sign in to Pomodoso and approve the permissions you want to grant.</p>
            <code className="mt-3 block select-all break-all rounded bg-neutral-950 p-3 text-sm text-orange-300">{MCP_REMOTE_URL}</code>
            <p className="mt-3 text-sm text-neutral-300">In Claude Code, run:</p>
            <pre className="mt-2 overflow-x-auto rounded bg-neutral-950 p-3 text-sm text-orange-300"><code>{`claude mcp add --transport http pomodoso ${MCP_REMOTE_URL}`}</code></pre>
          </section>
          <section aria-labelledby="mcp-stdio-title" className="min-w-0 rounded-xl border border-neutral-700 bg-neutral-900 p-5">
            <h2 id="mcp-stdio-title" className="text-lg font-bold text-white">Local connection (stdio)</h2>
            <p className="mt-2 text-sm text-neutral-300">With Node.js 22 or later, pair on the machine that runs your MCP client. Follow the link printed by the command and enter the verification code.</p>
            <pre className="mt-3 overflow-x-auto rounded bg-neutral-950 p-3 text-sm text-orange-300"><code>{'npx -y @pomodoso/mcp connect --name "My agent"'}</code></pre>
            <p className="mt-3 text-sm text-neutral-300">Configure the client to run <code>npx</code> with arguments <code>-y</code> and <code>@pomodoso/mcp</code>.</p>
          </section>
        </div>
        {MCP_TIMER_LAUNCHED && <section aria-labelledby="mcp-timer-title" className="mt-8">
          <h2 id="mcp-timer-title" className="text-lg font-bold text-white">Optional: your Chrome Pomodoro (macOS/Linux)</h2>
          <p className="mt-2 text-sm leading-relaxed text-neutral-300">A local connection can read and control the Pomodoro in the Pomodoso Chrome extension on the same computer. Remote connections and the iOS app can’t. Install the bridge, then allow it in the extension under Settings → Agents. Reading and changing the timer are separate opt-ins.</p>
          <pre className="mt-3 overflow-x-auto rounded bg-neutral-950 p-3 text-sm text-orange-300"><code>{'npx -y @pomodoso/mcp install-timer-host'}</code></pre>
          <p className="mt-3 text-sm leading-relaxed text-neutral-300">This needs a manually configured stdio entry (not the Claude Code plugin, whose arguments are fixed). Add <code>--local-timer-status</code> to read the timer, or <code>--local-timer-control</code> to also start, pause, resume and cancel it. Pause, resume and cancel only apply to the Pomodoro the agent last read, so a click or an alarm in between makes them fail safely; start only works while the timer is idle. Cancelling never logs time and is refused while a task is attached. After upgrading or switching Node, quit Chrome and run <code>install-timer-host</code> again (it refuses while Chrome holds the bridge open). To uninstall, revoke access in the extension, quit Chrome and run <code>npx -y @pomodoso/mcp remove-timer-host</code>.</p>
        </section>}
        <section aria-labelledby="mcp-skills-title" className="mt-8">
          <h2 id="mcp-skills-title" className="text-lg font-bold text-white">Optional: install the Claude Code skills</h2>
          <p className="mt-2 text-sm leading-relaxed text-neutral-300">The Claude Code plugin includes skills for using Pomodoso and authoring App YAML. The HTTP URL or npm pairing command alone connects the tools but does not install skills into your client. Inside Claude Code:</p>
          <pre className="mt-3 overflow-x-auto rounded bg-neutral-950 p-3 text-sm text-orange-300"><code>{'/plugin marketplace add Pomodoso/pomodoso-mcp\n/plugin install pomodoso@pomodoso'}</code></pre>
          <p className="mt-3 text-sm text-neutral-300">Then pair the plugin’s stdio profile in your terminal. Use either the plugin or a manually added server entry, not both:</p>
          <pre className="mt-3 overflow-x-auto rounded bg-neutral-950 p-3 text-sm text-orange-300"><code>{'npx -y @pomodoso/mcp connect --name "Claude Code" --profile claude-code'}</code></pre>
          <p className="mt-2 text-sm text-neutral-300">If you connected manually, including Claude Code over HTTP, you can import the <a className="text-orange-400 hover:underline" href="https://github.com/Pomodoso/pomodoso-mcp/tree/main/skills">skills</a> separately in clients that support them.</p>
        </section>
        <section aria-labelledby="mcp-examples-title" className="mt-8">
          <h2 id="mcp-examples-title" className="text-lg font-bold text-white">What to ask your agent</h2>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {MCP_EXAMPLES.map(e => (
              <li key={e.title} className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
                <div className="text-xs font-bold uppercase tracking-wider text-orange-400">{e.title}</div>
                <p className="mt-2 text-sm text-white">“{e.ask}”</p>
                <p className="mt-2 text-sm text-neutral-400">{e.does}</p>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="mcp-limit-title" className="mt-8">
          <h2 id="mcp-limit-title" className="text-lg font-bold text-white">Limits and permissions</h2>
          <p className="mt-2 text-sm leading-relaxed text-neutral-300">Free accounts include {MCP_FREE_LIMIT} changes a day, shared across every connected agent and renewed at midnight in your time zone. Changes, reports and App computed values count; reading your tasks, habits, meetings and Apps doesn’t. Free agent sync requires your consent and covers one Pomodoso device. <Link to="/pricing" className="text-orange-400 hover:underline">Pro and Founder Lifetime</Link> have unlimited MCP uses.</p>
          <p className="mt-2 text-sm leading-relaxed text-neutral-300">Only grant the scopes a client needs. You can revoke a connection from Settings → Agents.</p>
        </section>
      </>}
    </main>
  );
}
