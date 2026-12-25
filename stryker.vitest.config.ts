// The normal suite without its timing tests: instrumented code is slow.
import { mergeConfig } from 'vitest/config'
import base from './vitest.config'

export default mergeConfig(base, { test: { testNamePattern: /^(?!.*(?:linear|fast|budget|quick|once per page|seconds|terminat)).*$/i } })
