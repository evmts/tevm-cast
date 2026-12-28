import { HelpText } from './HelpText'

export class FetchFunctionSignature {
  async run4Byte(args: string[]): Promise<string> {
    if (args.length !== 1) {
      return HelpText.fourByteHelp
    }

    const selector = args[0].toLowerCase()
    try {
      const response = await fetch(`https://api.openchain.xyz/signature-database/v1/lookup?function=${encodeURIComponent(selector)}&filter=true`, {
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`)
      }

      const data = await response.json()
      const functions = data?.result?.function
      if (data?.ok !== true || !functions || typeof functions !== 'object' || Array.isArray(functions)) {
        throw new Error('Invalid signature lookup response')
      }
      // OpenChain returns null when no signatures match a selector.
      const matches = functions[selector] ?? []
      if (!Array.isArray(matches) || !matches.every(match =>
        typeof match?.name === 'string' && match.name.length && typeof match.filtered === 'boolean'
      )) {
        throw new Error('Invalid signature lookup results')
      }
      const signatures = matches.filter(match => !match.filtered).map(match => match.name)
      return signatures.length ? signatures.join('\n') : 'No matching function signatures found.'
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        return 'Error fetching function signatures: request timed out.'
      }
      return `Error fetching function signatures: ${error}`
    }
  }
}
