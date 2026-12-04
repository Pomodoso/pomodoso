import { Link } from 'react-router-dom';
import { MCP_FREE_LIMIT, MCP_LAUNCHED, MCP_REMOTE_URL } from '../lib/mcp-launch.ts';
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
          </section>
          <section aria-labelledby="mcp-stdio-title" className="min-w-0 rounded-xl border border-neutral-700 bg-neutral-900 p-5">
            <h2 id="mcp-stdio-title" className="text-lg font-bold text-white">Local connection (stdio)</h2>
            <p className="mt-2 text-sm text-neutral-300">With Node.js 22 or later, pair on the machine that runs your MCP client. Follow the link printed by the command and enter the verification code.</p>
            <pre className="mt-3 overflow-x-auto rounded bg-neutral-950 p-3 text-sm text-orange-300"><code>{'npx -y @pomodoso/mcp connect --name "My agent"'}</code></pre>
            <p className="mt-3 text-sm text-neutral-300">Configure the client to run <code>npx</code> with arguments <code>-y</code> and <code>@pomodoso/mcp</code>.</p>
          </section>
        </div>
        <section aria-labelledby="mcp-limit-title" className="mt-8">
          <h2 id="mcp-limit-title" className="text-lg font-bold text-white">Limits and permissions</h2>
          <p className="mt-2 text-sm leading-relaxed text-neutral-300">Free accounts have {MCP_FREE_LIMIT} metered uses per day, shared across every connected agent. Writes and reports count; ordinary reads don’t. Free agent sync requires your consent and covers one Pomodoso device. <Link to="/pricing" className="text-orange-400 hover:underline">Pro and Founder Lifetime</Link> have unlimited MCP uses.</p>
          <p className="mt-2 text-sm leading-relaxed text-neutral-300">Only grant the scopes a client needs. You can revoke a connection from Settings → Agents.</p>
        </section>
      </>}
    </main>
  );
}
