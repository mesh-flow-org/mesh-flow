import { describe, expect, test } from 'vitest'
import { SignInNeededError, signInOf } from '../src/tools/sign-in-needed.mts'

describe('signInOf', () => {
	test('names the site of a sign-in in the one way it is kept', () => {
		// Arrange
		const error = new SignInNeededError('forge', { site: 'https://Forge.example.com/' })

		// Act
		const target = signInOf(error)

		// Assert
		expect(target).toEqual({ connector: 'forge', site: 'https://forge.example.com' })
	})

	test('says nothing of an error that names a site that is not one, rather than a sign-in without it', () => {
		// Arrange
		const error = Object.assign(new Error('Sign in.'), { signInTo: 'forge', signInSite: 'ftp://forge.example.com' })

		// Act
		const target = signInOf(error)

		// Assert
		expect(target).toBeUndefined()
	})
})
