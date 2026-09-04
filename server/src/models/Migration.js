import mongoose from 'mongoose';

/**
 * Ledger of applied migrations.
 *
 * The runner reads this to decide what still needs to run, so a migration
 * executes exactly once per database even across repeated deploys.
 */

const migrationSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, index: true },
    appliedAt: { type: Date, default: Date.now },
    durationMs: { type: Number },
    /** Checksum of the migration file when it ran, to detect later edits. */
    checksum: { type: String },
  },
  { timestamps: false },
);

// Guarded registration: a module registry that re-evaluates this file (the
// test runner isolates modules per spec file) must reuse the compiled model
// rather than throw OverwriteModelError.
const Migration = mongoose.models.Migration ?? mongoose.model('Migration', migrationSchema);

export default Migration;
