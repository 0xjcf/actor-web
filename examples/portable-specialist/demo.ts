import { startSourceReview } from './review.js';
import { createReviewScript, reviewAssignment } from './scripted-review.js';

const review = startSourceReview(
  reviewAssignment,
  { provider: createReviewScript('grounded') },
  { assignmentId: 'demo-review', revision: 1 }
);
console.log(JSON.stringify(await review.result));
console.log(JSON.stringify(review.readEvidence()));
