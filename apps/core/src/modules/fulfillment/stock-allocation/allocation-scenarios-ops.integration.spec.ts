import { describeScenarioOps } from './__support__/scenario-suite';

// 실행: npm run test:core:integration:local -- allocation-scenarios
describeScenarioOps(process.env.DATABASE_URL);
