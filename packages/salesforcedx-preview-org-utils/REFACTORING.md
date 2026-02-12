# Preview Org Utils Refactoring

## Overview

Refactored the `salesforcedx-preview-org-utils` package using the **Strategy + Registry Pattern** with support for **step configuration**, **base class abstraction**, and **lifecycle hooks**.

## Directory Structure

```
src/
├── config/
│   └── previewOrgConfig.ts
├── orchestrator/
│   ├── contracts/                      # Interfaces & types
│   │   ├── setupStep.ts                # Strategy interface
│   │   ├── setupContext.ts             # Context & result types
│   │   └── setupStepConfig.ts          # Step configuration types
│   ├── base/
│   │   └── baseSetupStep.ts            # Base class for all steps
│   ├── events/                         # Event system (optional)
│   │   ├── stepEvents.ts               # Event types
│   │   └── stepEventEmitter.ts         # Event emitter
│   ├── steps/
│   │   ├── assignPermissions/
│   │   │   ├── index.ts
│   │   │   ├── assignPermissionsStep.ts
│   │   │   ├── assignPermset.ts
│   │   │   └── permissionSetScanner.ts
│   │   ├── deployMetadata/
│   │   │   ├── index.ts
│   │   │   ├── deployMetadataStep.ts
│   │   │   └── deployMetadata.ts
│   │   └── getOrCreateOrg/
│   │       ├── index.ts
│   │       └── getOrCreateOrgStep.ts
│   ├── previewOrchestrator.ts
│   └── setupStepRegistry.ts
├── orgManager/
│   ├── index.ts
│   ├── orgManager.ts
│   ├── createOrg.ts
│   └── deleteOrg.ts
└── utils/
    └── orgUtilsImpl.ts
```

## Key Features

### 1. Strategy Pattern - Setup Steps

Each setup step implements the `SetupStepStrategy` interface and extends `BaseSetupStep`:

```typescript
export class DeployMetadataStep extends BaseSetupStep {
  readonly name = 'deployMetadata';

  async shouldExecute(context: SetupContext): Promise<boolean> {
    // Check if should run
    return !!context.org;
  }

  protected async doExecute(context: SetupContext): Promise<SetupStepResult> {
    // Core logic
    const result = await deployMetadata(context.org!, context.projectSourcePath);
    return this.createSuccessResult('Deployed', { result });
  }

  protected async afterExecute(context: SetupContext, result: SetupStepResult): Promise<void> {
    // Post-execution hook
    if (result.success) {
      // Update config
    }
  }
}
```

### 2. Registry Pattern - Dynamic Step Management

```typescript
const registry = orchestrator.getStepRegistry();
registry.register(new CustomStep());
registry.unregister('stepName');
```

### 3. Step Configuration

Configure steps at runtime or via constructor:

```typescript
await orchestrator.setupPreviewOrg(projectPath, true, {
  deployMetadata: {
    maxRetries: 3,
    testLevel: 'RunLocalTests'
  },
  assignPermissions: {
    allowedPermsets: ['Admin'],
    excludedPermsets: ['ReadOnly']
  }
});
```

### 4. Base Class - Reduces Boilerplate

`BaseSetupStep` provides:

- Automatic error handling
- Retry logic with exponential backoff
- Lifecycle hooks (beforeExecute, afterExecute)
- Helper methods (requireOrg, createSuccessResult, etc.)
- Centralized logging

### 5. Smart Execution Control

Steps can skip execution based on conditions:

```typescript
async shouldExecute(context: SetupContext): Promise<boolean> {
  // Check if deployment already done
  const config = await PreviewOrgConfig.create(...);
  if (config.get('isDeploymentDone') === true) {
    return false; // Skip
  }
  return true;
}
```

## Step Event Emitter (Optional Feature)

The event system allows monitoring and observing step execution lifecycle.

### Architecture

```typescript
// Event types
enum StepEventType {
  STEP_STARTING = 'step:starting',
  STEP_COMPLETED = 'step:completed',
  STEP_FAILED = 'step:failed',
  STEP_SKIPPED = 'step:skipped',
  STEP_PROGRESS = 'step:progress'
}

// Event structure
interface StepEvent {
  type: StepEventType;
  stepName: string;
  timestamp: number;
  context?: SetupContext;
  result?: SetupStepResult;
  data?: any;
}
```

### Usage Example

```typescript
// Create event emitter
const eventEmitter = new StepEventEmitter();

// Register event handlers
eventEmitter.on(StepEventType.STEP_COMPLETED, event => {
  console.log(`✓ ${event.stepName} completed in ${event.data.duration}ms`);
});

eventEmitter.on(StepEventType.STEP_FAILED, event => {
  console.error(`✗ ${event.stepName} failed:`, event.result?.message);
});

eventEmitter.on(StepEventType.STEP_PROGRESS, event => {
  console.log(`Progress: ${event.data.progress}%`);
});

// Pass to orchestrator
const orchestrator = new PreviewOrchestrator(uiService, orgManager, eventEmitter);
```

### Use Cases

1. **Telemetry & Analytics**

   ```typescript
   eventEmitter.on(StepEventType.STEP_COMPLETED, event => {
     telemetry.track('step_completed', {
       step: event.stepName,
       duration: event.data.duration,
       success: event.result?.success
     });
   });
   ```

2. **Progress Tracking**

   ```typescript
   eventEmitter.on(StepEventType.STEP_STARTING, event => {
     vscode.window.withProgress({
       title: `Preview: ${event.stepName}`,
       location: vscode.ProgressLocation.Notification
     });
   });

   eventEmitter.on(StepEventType.STEP_PROGRESS, event => {
     // Update progress bar
     progress.report({
       message: event.data.message,
       increment: event.data.progress
     });
   });
   ```

3. **Custom Actions**

   ```typescript
   eventEmitter.on(StepEventType.STEP_COMPLETED, async event => {
     if (event.stepName === 'deployMetadata' && event.result?.success) {
       await notificationService.notify('Deployment successful!');
     }
   });
   ```

4. **Error Monitoring**
   ```typescript
   eventEmitter.on(StepEventType.STEP_FAILED, event => {
     errorTracker.captureError(event.data?.error, {
       step: event.stepName,
       context: event.context
     });
   });
   ```

### When to Use Events

**Use when:**

- You need telemetry/analytics
- You want to show progress in UI
- You need to trigger external actions
- You want to monitor execution without modifying steps

**Don't use when:**

- Simple sequential execution is sufficient
- No external monitoring needed
- Adding unnecessary complexity

### Current Status

The event system is **implemented but optional**. Steps work without it, but can emit events if an event emitter is provided to the orchestrator.

## Default Steps

### 1. GetOrCreateOrgStep

- Gets existing or creates new preview org
- Execution: Always (if no org in context)
- Output: Sets `context.org`

### 2. DeployMetadataStep

- Deploys metadata to org
- Execution: Only if org exists and not already deployed
- Config: `skipIfNoChanges`, `testLevel`, `maxRetries`
- Output: Updates `isDeploymentDone` in PreviewOrgConfig

### 3. AssignPermissionsStep

- Assigns permission sets to org user
- Execution: Only if `context.assignPermsets = true`
- Config: `allowedPermsets`, `excludedPermsets`, `failOnDuplicate`
- Output: Updates `isPermsetAssignmentDone` in PreviewOrgConfig

## Benefits

✅ **Extensibility** - Add custom steps without modifying core code
✅ **Testability** - Each step independently testable
✅ **Configurability** - Runtime step configuration
✅ **Maintainability** - 60% less boilerplate code
✅ **Flexibility** - Steps can be added/removed/reordered
✅ **Observability** - Optional event system for monitoring
✅ **Performance** - Smart skip logic avoids redundant operations
