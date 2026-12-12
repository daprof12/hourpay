import { config } from "../config.js";

export interface Fees { employerBps: number; workerBps: number }

/**
 * A job's fee rates, fixed when it was posted (jobs.employer_fee_bps / worker_fee_bps), so an admin fee change never
 * touches money already in escrow. Pass a row that selected those columns; with no row (a job not posted yet) it's
 * today's rates.
 */
export const feesOf = (row?: { employer_fee_bps?: unknown; worker_fee_bps?: unknown } | null): Fees => ({
  employerBps: row?.employer_fee_bps != null ? Number(row.employer_fee_bps) : config.fees.employerBps,
  workerBps: row?.worker_fee_bps != null ? Number(row.worker_fee_bps) : config.fees.workerBps,
});

/** Add to a SELECT that joins `jobs j`, for feesOf(). */
export const JOB_FEES = "j.employer_fee_bps, j.worker_fee_bps";
