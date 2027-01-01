import { describeScenarioSeeds } from './__support__/scenario-suite';

// 실행: npm run test:core:integration:local -- allocation-scenarios
describeScenarioSeeds(process.env.DATABASE_URL, 1);
