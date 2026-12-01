# Adoption Task Tracker

A CRUD app for tracking adoption tasks and stakeholder concerns. It runs on **Azure App Service** and stores data in **Azure Table Storage**.

- **Tasks**: a board with four columns (Not started → In progress → Blocked → Done). You can drag tasks between columns. Each task has a phase (Assess / Pilot / Rollout / Optimise), a priority, an owner and a due date. Overdue tasks are flagged.
- **Stakeholder concerns**: each concern records the stakeholder and their role, the concern, its severity, its status (Open / Addressing / Resolved) and the response or mitigation. A concern can be linked to a task.
- **Dashboard**: overall adoption progress, the number of overdue tasks, and open high or critical concerns.

## Architecture

```
Browser ──► Azure App Service (Linux, Node 20)
              server.js — REST API + static UI
                 │  @azure/data-tables
                 ▼
            Azure Storage Account — Table Storage
              ├─ AdoptionTasks        (PartitionKey "tasks")
              └─ StakeholderConcerns  (PartitionKey "concerns")
```

## API

| Method | Route | Description |
|---|---|---|
| GET | `/api/health` | Health check and storage mode |
| GET | `/api/tasks` · `/api/concerns` | List all |
| GET | `/api/{kind}/{id}` | Get one |
| POST | `/api/{kind}` | Create |
| PUT | `/api/{kind}/{id}` | Update (partial) |
| DELETE | `/api/{kind}/{id}` | Delete (deleting a task unlinks its concerns) |

## Run locally

```bash
npm install
npm start          # in-memory storage when no connection string is set
# or, against Azure:
AZURE_STORAGE_CONNECTION_STRING="..." npm start
```

## CI/CD (GitHub Actions)

Every push to `main` runs `.github/workflows/azure-deploy.yml`:

1. **Build and test**: install dependencies, check syntax, and run API smoke tests against an in-memory store (create, update, validation errors, delete, 404). Then package the app *with* its production `node_modules`, so Azure does not need to build anything.
2. **Deploy**: log in to Azure with **OIDC**, using a user-assigned managed identity that trusts only this repo's `main` branch and has the *Website Contributor* role on this web app only. Zip-deploy to App Service, then wait for the live `/api/health` check to pass.

Pull requests run only the build-and-test job. No passwords or publish profiles are stored. The secrets `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_SUBSCRIPTION_ID` are identifiers, not credentials.

## Deploy to Azure (manual, first-time setup)

```bash
RG=adoption-tracker-rg; LOC=centralindia
ST=adopttrk$RANDOM; APP=adoption-tracker-$RANDOM

az group create -n $RG -l $LOC
az storage account create -n $ST -g $RG -l $LOC --sku Standard_LRS
CONN=$(az storage account show-connection-string -n $ST -g $RG -o tsv)
az appservice plan create -n adoption-plan -g $RG --sku F1 --is-linux
az webapp create -n $APP -g $RG -p adoption-plan --runtime "NODE:20-lts"
az webapp config appsettings set -n $APP -g $RG --settings \
  AZURE_STORAGE_CONNECTION_STRING="$CONN" SCM_DO_BUILD_DURING_DEPLOYMENT=false ENABLE_ORYX_BUILD=false
npm install --omit=dev
zip -r app.zip server.js package.json public node_modules
az webapp deploy -n $APP -g $RG --src-path app.zip --type zip
```

The tables are created automatically when the app first starts.
