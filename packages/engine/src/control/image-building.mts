import { z } from 'zod'

/** A sandbox image build under way, as `GET /app/building` answers it: when it started, as an ISO time. */
export const ImageBuilding = z.object({ since: z.string() })
export type ImageBuilding = z.infer<typeof ImageBuilding>
