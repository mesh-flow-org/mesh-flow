import { ociArchitecture, ociOperatingSystem } from '@mesh-flow/sandbox-image'

/**
 * The build arguments that BuildKit gives a value itself once an `ARG` without a default names them,
 * such as `TARGETARCH` for the download of a tool. An image is built on the platform it's for.
 */
export function platformArguments(): ReadonlyMap<string, string> {
	const architecture = ociArchitecture()
	return new Map(
		['TARGET', 'BUILD'].flatMap((side) => [
			[`${side}PLATFORM`, `${ociOperatingSystem}/${architecture}`],
			[`${side}OS`, ociOperatingSystem],
			[`${side}ARCH`, architecture],
			[`${side}VARIANT`, ''],
		]),
	)
}
