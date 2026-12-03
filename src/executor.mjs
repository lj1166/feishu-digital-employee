// 执行层：用 Agent SDK 跑一轮 Claude Code。
// 以后要把长任务放独立会话、tmux 或远端机器，只换这个模块的实现，接口 run() 不变。
import { query } from '@anthropic-ai/claude-agent-sdk'
import { config, expand, loadMcpServers, EMPLOYEE_DIR } from './config.mjs'

const mcpServers = loadMcpServers()

/**
 * @param {{ prompt: string, sessionId?: string, onEvent?: (msg) => void }} req
 * @returns {Promise<{ text: string, sessionId: string, isError: boolean, costUsd: number, turns: number }>}
 */
export async function run({ prompt, sessionId, onEvent }) {
  try {
    return await runOnce({ prompt, sessionId, onEvent })
  } catch (e) {
    // 会话记录丢了（清理过或换过机器）就新开一个会话重来
    if (sessionId && /session|conversation|not found|No such/i.test(e.message)) return runOnce({ prompt, onEvent })
    throw e
  }
}

async function runOnce({ prompt, sessionId, onEvent }) {
  const abortController = new AbortController()
  const timer = setTimeout(() => abortController.abort(), config.turnTimeoutMin * 60_000)
  let sid = sessionId || '', result = null
  try {
    for await (const msg of query({
      prompt,
      options: {
        cwd: EMPLOYEE_DIR,
        resume: sessionId || undefined,
        settingSources: ['project'], // 只读员工目录的 CLAUDE.md 和设置，不读主人的全局规则
        skills: config.skills,
        mcpServers,
        strictMcpConfig: true,
        additionalDirectories: config.extraDirs.map(expand),
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
        pathToClaudeCodeExecutable: config.claudePath || undefined,
        model: config.model || undefined,
        abortController,
      },
    })) {
      onEvent?.(msg)
      if (msg.type === 'system' && msg.subtype === 'init') sid = msg.session_id
      if (msg.type === 'result') result = msg
    }
  } finally {
    clearTimeout(timer)
  }
  if (abortController.signal.aborted) {
    return { text: `这次处理超过 ${config.turnTimeoutMin} 分钟被中止了，可以把问题拆小一点再问我。`, sessionId: sid, isError: true, costUsd: 0, turns: 0 }
  }
  if (!result) throw new Error('执行结束但没有拿到结果')
  const text = result.subtype === 'success' ? result.result : `处理没有完成（${result.subtype}）${result.errors?.join('；') || ''}`
  return { text: text || '（没有产出内容）', sessionId: result.session_id || sid, isError: result.is_error, costUsd: result.total_cost_usd || 0, turns: result.num_turns || 0 }
}
